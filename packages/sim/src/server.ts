// 内蒙古师范大学本地学校模拟器主体：路径前缀模式 / 主机名模式 + 延迟/错误/限流注入 + 控制面 /__sim/*。
import http from 'node:http';
import https from 'node:https';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo, Socket } from 'node:net';
import { generateCerts, type CertBundle } from './cert.ts';
import { parseCookies, json, text, type SimRequest, type SimResponse } from './http.ts';
import { buildWorld, type World } from './world.ts';
import { DEFAULTS, SimState, type SimOptions } from './state.ts';
import { AuthSite } from './sites/auth.ts';
import { JwxtSite } from './sites/jwxt.ts';
import { CollegeSite } from './sites/college.ts';
import { MiscSite } from './sites/misc.ts';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const CERT_HOSTS = ['*.imnu.edu.cn', 'imnu.edu.cn', 'api.github.com', 'github.com', 'localhost', '127.0.0.1'];

export interface Site {
  hosts: string[] | ((h: string) => boolean);
  handle(req: SimRequest): SimResponse | null | Promise<SimResponse | null>;
}

export interface CreateOptions extends Partial<SimOptions> {
  host?: string;
  httpPort?: number;
  httpsPort?: number | null;
  certDir?: string;
  world?: World;
  log?: (line: string) => void;
}

interface Bucket { requests: number; ms: number; bytesOut: number }
export interface SimStats {
  since: string;
  requests: number;
  bytesIn: number;
  bytesOut: number;
  connections: number;
  delayMs: number;
  errorsInjected: number;
  rateLimited: number;
  byHost: Record<string, Bucket>;
  byPath: Record<string, number>;
  byClient: Record<string, Bucket>;
  unrouted: { method: string; url: string; status: number }[];
}

function emptyStats(): SimStats {
  return {
    since: new Date().toISOString(),
    requests: 0,
    bytesIn: 0,
    bytesOut: 0,
    connections: 0,
    delayMs: 0,
    errorsInjected: 0,
    rateLimited: 0,
    byHost: {},
    byPath: {},
    byClient: {},
    unrouted: [],
  };
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

export class Sim {
  state!: SimState;
  stats: SimStats = emptyStats();
  opts: SimOptions;
  httpServer!: http.Server;
  httpsServer: https.Server | null = null;
  httpPort = 0;
  httpsPort = 0;
  certs: CertBundle | null = null;
  caFile: string | null = null;
  sites: Site[] = [];
  private rl = new Map<string, number[]>();
  private freshSockets = new WeakSet<Socket>();
  private co: CreateOptions;

  constructor(co: CreateOptions) {
    this.co = co;
    this.opts = { ...DEFAULTS, ...Object.fromEntries(Object.entries(co).filter(([k]) => k in DEFAULTS)) } as SimOptions;
    this.reset(true);
  }

  get world(): World { return this.state.world; }
  get baseUrl(): string { return `http://${this.co.host ?? '127.0.0.1'}:${this.httpPort}`; }
  prefixUrl(url: string): string { const u = new URL(url); return `${this.baseUrl}/${u.host}${u.pathname}${u.search}`; }

  reset(stateToo = true) {
    this.stats = emptyStats();
    this.rl.clear();
    if (!stateToo) return;
    this.state = new SimState(this.co.world ?? buildWorld(this.opts.seed), this.opts);
    this.sites = [
      new AuthSite(this.state),
      new JwxtSite(this.state),
      new CollegeSite(this.state),
      new MiscSite(this.state),
    ];
  }

  confirmQr(shortId?: string, studentId?: string): boolean {
    const target = shortId ? this.state.qr.get(shortId) : [...this.state.qr.values()].at(-1);
    if (!target) return false;
    target.confirmed = true;
    if (studentId) target.studentId = studentId;
    return true;
  }

  async start(): Promise<this> {
    const host = this.co.host ?? '127.0.0.1';
    this.httpServer = http.createServer((q, r) => void this.onRequest(q, r, 'http'));
    this.httpServer.on('connection', s => { this.stats.connections++; this.freshSockets.add(s); });
    await new Promise<void>(res => this.httpServer.listen(this.co.httpPort ?? 0, host, res));
    this.httpPort = (this.httpServer.address() as AddressInfo).port;
    if (this.co.httpsPort !== null) {
      this.certs = generateCerts(CERT_HOSTS);
      if (this.co.certDir) {
        mkdirSync(this.co.certDir, { recursive: true });
        this.caFile = join(this.co.certDir, 'ca.pem');
        writeFileSync(this.caFile, this.certs.ca.cert);
      }
      this.httpsServer = https.createServer({ cert: this.certs.leaf.cert, key: this.certs.leaf.key }, (q, r) => void this.onRequest(q, r, 'https'));
      this.httpsServer.on('secureConnection', s => { this.stats.connections++; this.freshSockets.add(s as unknown as Socket); });
      await new Promise<void>(res => this.httpsServer!.listen(this.co.httpsPort ?? 0, host, res));
      this.httpsPort = (this.httpsServer.address() as AddressInfo).port;
    }
    return this;
  }

  async close() {
    for (const s of [this.httpServer, this.httpsServer]) {
      if (s) {
        s.closeAllConnections?.();
        await new Promise<void>(r => s.close(() => r()));
      }
    }
  }

  private async onRequest(q: http.IncomingMessage, r: http.ServerResponse, listener: 'http' | 'https') {
    const chunks: Buffer[] = [];
    for await (const c of q) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const target = q.url ?? '/';
    if (target.startsWith('/__sim/')) return this.control(q, r, target, body);

    const hostHdr = String(q.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
    let host: string, rest: string, scheme: 'http' | 'https';
    const seg = /^\/([^/?#]+)(\/[^]*)?$/.exec(target);
    if (hostHdr && HOST_RE.test(hostHdr) && !/^[\d.]+$/.test(hostHdr) && hostHdr !== 'localhost') {
      host = hostHdr; rest = target; scheme = listener;
    } else if (seg && HOST_RE.test(seg[1]!)) {
      host = seg[1]!.toLowerCase(); rest = seg[2] ?? '/'; scheme = 'https';
    } else {
      r.writeHead(404, { 'content-type': 'text/plain' });
      r.end('sim: 未知主机（路径前缀模式请用 /<host>/<path>）');
      return;
    }

    const req = this.makeRequest(q.method ?? 'GET', scheme, host, rest, q.headers, body);
    const fresh = this.freshSockets.has(q.socket);
    this.freshSockets.delete(q.socket);
    const t0 = performance.now();
    let res: SimResponse;
    const rlKey = host + '|' + req.client;

    if (this.opts.rateLimit && this.limited(rlKey)) {
      this.stats.rateLimited++;
      res = { status: 429, headers: [['content-type', 'text/html;charset=UTF-8'], ['retry-after', '10']], body: Buffer.from('<html><body>请求过于频繁，请稍后再试</body></html>') };
    } else if (this.opts.errorRate > 0 && this.state.errRng.next() < this.opts.errorRate) {
      this.stats.errorsInjected++;
      if (this.opts.errorMode === 'reset') {
        await sleep(this.rtt(host));
        q.socket.destroy();
        this.count(req, 0, performance.now() - t0);
        return;
      }
      res = { status: 502, headers: [['content-type', 'text/html;charset=UTF-8']], body: Buffer.from('<html><body><h1>502 Bad Gateway</h1></body></html>') };
    } else {
      try { res = (await this.dispatchSite(req)) ?? this.unrouted(req); }
      catch (e) {
        this.co.log?.(`sim 处理出错 ${req.url}: ${(e as Error).stack}`);
        res = { status: 500, headers: [['content-type', 'text/plain']], body: Buffer.from('sim internal error') };
      }
    }

    let delay = this.rtt(host) + (fresh ? this.opts.connectRtts * this.rtt(host) : 0);
    if (this.opts.bandwidthKBps) delay += res.body.length / (this.opts.bandwidthKBps * 1.024);
    const spent = performance.now() - t0;
    if (delay > spent) await sleep(delay - spent);
    this.stats.delayMs += Math.max(0, delay - spent);

    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of res.headers) {
      const prev = headers[k];
      headers[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
    }
    headers['content-length'] = String(res.body.length);
    r.writeHead(res.status, headers);
    r.end(res.body);
    this.count(req, res.body.length, performance.now() - t0);
  }

  private rtt(host: string) { return this.opts.rttByHost[host] ?? this.opts.rttMs; }

  private limited(key: string): boolean {
    const { windowMs, max } = this.opts.rateLimit!;
    const now = Date.now();
    const l = (this.rl.get(key) ?? []).filter(t => now - t < windowMs);
    const over = l.length >= max;
    if (!over) l.push(now);
    this.rl.set(key, l);
    return over;
  }

  makeRequest(method: string, scheme: 'http' | 'https', host: string, target: string, headers: http.IncomingHttpHeaders, body: Buffer): SimRequest {
    const qi = target.indexOf('?');
    const path = qi >= 0 ? target.slice(0, qi) : target;
    const query = new URLSearchParams(qi >= 0 ? target.slice(qi + 1) : '');
    const ct = String(headers['content-type'] ?? '');
    const form = method === 'POST' && (ct.includes('application/x-www-form-urlencoded') || (!ct && body.length))
      ? new URLSearchParams(body.toString('utf8'))
      : new URLSearchParams();
    return {
      method,
      scheme,
      host,
      target,
      path,
      query,
      headers,
      cookies: parseCookies(String(headers.cookie ?? '')),
      body,
      form,
      url: `${scheme}://${host}${target}`,
      client: String(headers['x-sim-session'] ?? 'default'),
    };
  }

  async dispatchSite(req: SimRequest): Promise<SimResponse | null> {
    if (this.opts.failPaths.length && this.opts.failPaths.includes(req.host + req.path)) {
      this.stats.errorsInjected++;
      return { status: 500, headers: [['content-type', 'text/html;charset=UTF-8']], body: Buffer.from('<html><body><h1>500 Internal Server Error</h1></body></html>') };
    }
    for (const s of this.sites) {
      const ok = typeof s.hosts === 'function' ? s.hosts(req.host) : s.hosts.includes(req.host);
      if (ok) {
        const res = await s.handle(req);
        if (res) return res;
      }
    }
    return null;
  }

  private unrouted(req: SimRequest): SimResponse {
    if (this.stats.unrouted.length < 500) this.stats.unrouted.push({ method: req.method, url: req.url, status: 404 });
    return { status: 404, headers: [['content-type', 'text/html;charset=UTF-8']], body: Buffer.from('<html><body><h1>404 Not Found</h1></body></html>') };
  }

  private count(req: SimRequest, bytes: number, ms: number) {
    const s = this.stats;
    s.requests++;
    s.bytesIn += req.body.length;
    s.bytesOut += bytes;
    for (const [m, k] of [[s.byHost, req.host], [s.byClient, req.client]] as const) {
      const b = m[k] ??= { requests: 0, ms: 0, bytesOut: 0 };
      b.requests++; b.ms += ms; b.bytesOut += bytes;
    }
    const key = `${req.method} ${req.host}${req.path}`;
    s.byPath[key] = (s.byPath[key] ?? 0) + 1;
  }

  private control(q: http.IncomingMessage, r: http.ServerResponse, target: string, body: Buffer) {
    const u = new URL(target, 'http://x');
    const send = (res: SimResponse) => {
      const h: Record<string, string> = {};
      for (const [k, v] of res.headers) h[k] = v;
      r.writeHead(res.status, h);
      r.end(res.body);
    };
    switch (u.pathname) {
      case '/__sim/stats': {
        const c = u.searchParams.get('client');
        return send(json(c ? { client: c, ...(this.stats.byClient[c] ?? { requests: 0, ms: 0, bytesOut: 0 }) } : this.stats));
      }
      case '/__sim/reset':
        this.reset(u.searchParams.get('state') === '1');
        return send(json({ ok: true }));
      case '/__sim/config': {
        if (q.method === 'POST' && body.length) {
          const patch = JSON.parse(body.toString('utf8')) as Partial<SimOptions>;
          Object.assign(this.opts, patch);
        }
        return send(json(this.opts));
      }
      case '/__sim/confirm-qr': {
        const ok = this.confirmQr(u.searchParams.get('short_id') ?? undefined, u.searchParams.get('student_id') ?? undefined);
        return send(ok ? json({ ok: true }) : json({ error: 'qr not found' }, 404));
      }
      case '/__sim/expire': {
        this.state.jwxt.clear();
        return send(json({ ok: true }));
      }
      case '/__sim/ca.pem':
        return send(this.certs ? { status: 200, headers: [['content-type', 'application/x-pem-file']], body: Buffer.from(this.certs.ca.cert) } : text('https disabled', 404));
      case '/__sim/info':
        return send(json(this.info()));
      default:
        return send(text('unknown control endpoint', 404));
    }
  }

  info() {
    const w = this.world;
    return {
      httpPort: this.httpPort,
      httpsPort: this.httpsPort,
      baseUrl: this.baseUrl,
      caFile: this.caFile,
      accounts: w.accounts.map(a => ({ studentId: a.studentId, name: a.name, major: a.major, cohort: a.cohort })),
      term: w.term,
      counts: {
        scheduleRows: w.schedule.length,
        grades: w.grades.length,
        exams: w.exams.length,
        notices: w.notices.length,
      },
    };
  }
}

export async function createSim(opts: CreateOptions = {}): Promise<Sim> {
  return new Sim(opts).start();
}
