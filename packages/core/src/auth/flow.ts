import type { CaptchaChallenge, LoginStep, UserError } from '../api.ts';
import type { HostBridge, HostError, WebLoginCookie } from '../host.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../internal.ts';
import type { Route } from '../internal.ts';
import type { CookieJar } from '../net/cookies.ts';
import { CAS_ORIGIN, CAS_SERVICE, IEDU_ORIGIN, HTML_ACCEPT, PORTAL, casLoginUrl } from '../net/sites.ts';
import type { Transport } from '../net/transport.ts';
import type { Credential, Credentials } from './credentials.ts';
import type { Sessions } from './sessions.ts';

interface FlowOptions {
  transport: Pick<Transport, 'request'>;
  sessions: Sessions;
  credentials: Credentials;
  image: HostBridge['image'];
  host?: Pick<HostBridge, 'http' | 'info' | 'image' | 'auth'>;
  route: Route;
  now: () => number;
  onStep?: (step: LoginStep) => void;
  credentialRevision(username: string): string | undefined;
  accept(jar: CookieJar, username: string, ready: boolean, valid: () => boolean, revision?: string, remember?: Credential): Promise<boolean>;
  retainCas(jar: CookieJar, username: string, revision?: string, remember?: Credential): void;
}

const IDLE: LoginStep = { step: 'idle' };
const LOGIN_HEADERS = { Accept: HTML_ACCEPT, 'Upgrade-Insecure-Requests': '1' };

function rejected(code: UserError['code'], message: string): LoginStep {
  return { step: 'error', error: { code, message } };
}

function isHostError(error: unknown): error is HostError {
  return error !== null && typeof error === 'object' && !(error instanceof Error) &&
    'code' in error && typeof error.code === 'string' && 'message' in error && typeof error.message === 'string';
}

function errorStep(error: unknown): LoginStep {
  if (error instanceof SessionExpiredError) return rejected('session-expired', error.message);
  if (error instanceof ParseError) return rejected('parse', error.message);
  if (error instanceof NetworkError) {
    const code = error.kind !== 'http' ? 'offline' : error.status === 429 ? 'rate-limited' :
      (error.status ?? 0) >= 500 ? 'school-down' : 'internal';
    return rejected(code, error.message);
  }
  if (isHostError(error) && error.code === 'cancelled') return IDLE;
  return rejected('internal', isHostError(error) && error.code === 'io' ? '登录数据保存失败，请检查存储空间后重试' : '登录未完成，请重试');
}

export async function probeCurrentStudent(transport: Pick<Transport, 'request'>, jar: CookieJar, route: Route): Promise<string | null> {
  try {
    const reply = await transport.request(jar, route, 'GET', IEDU_ORIGIN + '/admin/api/jcsj/xnxq/getCurrentXnxq', {
      headers: { Accept: 'application/json, text/plain, */*', 'X-Requested-With': 'XMLHttpRequest', Referer: PORTAL },
      site: 'jwxt',
    });
    const parsed = JSON.parse(reply.text()) as { ret?: number; data?: { currentUserName?: string } };
    if (parsed?.ret === 0 && parsed.data?.currentUserName) {
      return String(parsed.data.currentUserName).trim();
    }
    return null;
  } catch (error) {
    if (error instanceof NetworkError || error instanceof SessionExpiredError || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function prepareJwxt(transport: Pick<Transport, 'request'>, jar: CookieJar, route: Route): Promise<boolean> {
  return (await probeCurrentStudent(transport, jar, route)) !== null;
}

/**
 * 判定 auth.imnu.edu.cn `/index.php/auth/base/check_comet_login` 轮询响应：
 * - 未扫码时返回 `{"code":0,"data":false,"message":"操作失败","error":"logic error"}` → `'pending'`
 * - 二维码失效时返回 `code === 'expired'` 或 `data === 'expired'` → `'expired'`
 * - 扫码确认后与学校前端 `if (res && res['data'])` 一致：`data` 为真值（非 `'expired'`）→ `'confirmed'`
 */
export function classifyImnuCometPoll(body: unknown): 'pending' | 'expired' | 'confirmed' {
  if (!body || typeof body !== 'object') return 'pending';
  const res = body as {
    code?: number | string;
    message?: string;
    data?: unknown;
  };
  if (res.code === 'expired' || res.data === 'expired') return 'expired';
  if (res.data && typeof res.data === 'object') {
    const d = res.data as { expired?: boolean; status?: number | string };
    if (d.expired || d.status === 'expired' || d.status === -1) return 'expired';
  }
  if (Boolean(res.data)) return 'confirmed';
  if (/过期|失效|expired/i.test(String(res.message ?? ''))) return 'expired';
  return 'pending';
}

function randomFingerprint(): string {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export class LoginFlow {
  #opts: FlowOptions;
  #qrJar: CookieJar | null = null;
  #casEntryUrl: string = casLoginUrl(CAS_SERVICE);
  #qrFingerprint: string = randomFingerprint();
  #qrToken = 0;
  #qrInFlight: Promise<LoginStep | 'pending' | 'expired'> | null = null;
  #qrExchanging = false;

  constructor(opts: FlowOptions) {
    this.#opts = opts;
  }

  #step(step: LoginStep): LoginStep {
    this.#opts.onStep?.(step);
    return step;
  }

  async start(..._args: unknown[]): Promise<LoginStep> {
    return this.#step(rejected('internal', '内蒙古师范大学统一身份认证已关闭密码登录，请使用微信扫码或网页登录。'));
  }

  async captcha(..._args: unknown[]): Promise<CaptchaChallenge> {
    throw new ParseError('auth.captcha', '当前登录方式不需要图形验证码');
  }

  async sendCode(..._args: unknown[]): Promise<LoginStep> {
    return this.#step(rejected('internal', '请使用应用内微信扫码或「打开网页登录」完成手机/邮箱验证。'));
  }

  async verify(..._args: unknown[]): Promise<LoginStep> {
    return this.#step(rejected('internal', '请使用应用内微信扫码或「打开网页登录」完成验证。'));
  }

  async qrStart(): Promise<{ imageData: string; shortId: string }> {
    const token = ++this.#qrToken;
    this.#qrInFlight = null;
    this.#qrExchanging = false;
    const fingerprint = randomFingerprint();
    const jar = this.#opts.sessions.newJar();
    // 从 jwxt.imnu.edu.cn 入口发起，跟随 303/302 初始化 jwxt 的 uid Cookie 与 auth 的 SID/query Cookie
    const entryRes = await this.#opts.transport.request(jar, this.#opts.route, 'GET', IEDU_ORIGIN + '/', {
      headers: LOGIN_HEADERS,
      raw: true,
    });
    if (token !== this.#qrToken) throw new NetworkError('offline', '扫码已取消');
    const landedUrl = entryRes.url.startsWith(CAS_ORIGIN) ? entryRes.url : casLoginUrl(CAS_SERVICE);
    const ajaxHeaders = {
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
      Origin: CAS_ORIGIN,
      Referer: landedUrl,
    };
    const qrRes = await this.#opts.transport.request(
      jar,
      this.#opts.route,
      'POST',
      `${CAS_ORIGIN}/auth/base/get_url_qrcode?login_type=wechat_work_oauth&extra=qrCode&format=image_data`,
      { headers: ajaxHeaders, form: {}, site: 'cas', raw: true, idempotent: false },
    );
    const json = JSON.parse(qrRes.text()) as {
      code?: number | string;
      message?: string;
      data?: { image_data?: string; short_id?: string };
    };
    if (!json?.data?.image_data || !json?.data?.short_id) {
      throw new ParseError('auth.qrStart', json?.message || '获取微信登录二维码失败');
    }
    if (token === this.#qrToken) {
      this.#qrJar = jar;
      this.#casEntryUrl = landedUrl;
      this.#qrFingerprint = fingerprint;
    }
    return { imageData: json.data.image_data, shortId: json.data.short_id };
  }

  async qrPoll(shortId: string): Promise<LoginStep | 'pending' | 'expired'> {
    if (this.#qrInFlight) return this.#qrInFlight;
    const task = this.#pollOnce(shortId).finally(() => {
      if (this.#qrInFlight === task) this.#qrInFlight = null;
    });
    this.#qrInFlight = task;
    return task;
  }

  async #pollOnce(shortId: string): Promise<LoginStep | 'pending' | 'expired'> {
    const jar = this.#qrJar;
    const casUrl = this.#casEntryUrl;
    const fingerprint = this.#qrFingerprint;
    const token = this.#qrToken;
    if (!jar) return 'expired';
    if (this.#qrExchanging) return 'pending';
    try {
      const pollRes = await this.#opts.transport.request(
        jar,
        this.#opts.route,
        'POST',
        `${CAS_ORIGIN}/index.php/auth/base/check_comet_login`,
        {
          headers: {
            Accept: 'application/json, text/javascript, */*; q=0.01',
            'X-Requested-With': 'XMLHttpRequest',
            Origin: CAS_ORIGIN,
            Referer: casUrl,
          },
          form: { extra: 'qrCode', short_id: shortId },
          site: 'cas',
          raw: true,
          idempotent: false,
        },
      );
      if (token !== this.#qrToken) return IDLE;
      const verdict = classifyImnuCometPoll(JSON.parse(pollRes.text()));
      if (verdict === 'pending' || verdict === 'expired') return verdict;

      this.#qrExchanging = true;
      this.#step({ step: 'verifying' });
      // 与认证页 `$('#wx_work_login_container').parents('form').submit()` 一致：POST 当前 CAS 登录地址，提交隐藏域 fingerprint
      await this.#opts.transport.request(
        jar,
        this.#opts.route,
        'POST',
        casUrl,
        {
          headers: { ...LOGIN_HEADERS, Origin: CAS_ORIGIN, Referer: casUrl },
          form: { fingerprint },
          casRedirect: true,
          raw: true,
          idempotent: false,
        },
      );
      if (token !== this.#qrToken) return IDLE;
      const studentId = await probeCurrentStudent(this.#opts.transport, jar, this.#opts.route);
      if (!studentId) {
        this.#qrJar = null;
        return this.#step(rejected('session-expired', '扫码已确认但未能建立教务会话，请刷新二维码或点击「打开网页登录」重试。'));
      }
      const accepted = await this.#opts.accept(
        jar,
        studentId,
        true,
        () => token === this.#qrToken,
        this.#opts.credentialRevision(studentId),
      );
      if (!accepted) {
        return token !== this.#qrToken ? IDLE : this.#step(rejected('internal', '登录状态保存失败，请重试。'));
      }
      this.#qrJar = null;
      return this.#step({ step: 'success', username: studentId });
    } catch (error) {
      if (error instanceof SyntaxError && !this.#qrExchanging) return 'pending';
      this.#qrJar = null;
      return this.#step(errorStep(error));
    }
  }

  async webLogin(): Promise<LoginStep> {
    const authBridge = this.#opts.host?.auth;
    if (!authBridge) {
      return this.#step(rejected('internal', '当前宿主不支持原生网页登录窗口。'));
    }
    const token = ++this.#qrToken;
    this.#step({ step: 'submitting' });
    try {
      const result = await authBridge.webLogin({
        url: IEDU_ORIGIN + '/',
        successHost: 'jwxt.imnu.edu.cn',
        loginPathKeywords: ['/admin/login', '/admin/caslogin', '/auth/'],
      });
      if (token !== this.#qrToken) return IDLE;
      const jar = this.#opts.sessions.newJar();
      injectWebCookies(jar, result.cookies);
      const studentId = await probeCurrentStudent(this.#opts.transport, jar, this.#opts.route);
      if (!studentId) {
        return this.#step(rejected('session-expired', '未能验证教务会话，请重试网页登录。'));
      }
      const accepted = await this.#opts.accept(
        jar,
        studentId,
        true,
        () => token === this.#qrToken,
        this.#opts.credentialRevision(studentId),
      );
      if (!accepted) {
        return token !== this.#qrToken ? IDLE : this.#step(rejected('internal', '登录状态保存失败，请重试。'));
      }
      return this.#step({ step: 'success', username: studentId });
    } catch (error) {
      if (token !== this.#qrToken) return IDLE;
      return this.#step(errorStep(error));
    }
  }

  cancel(): void {
    this.#qrToken++;
    this.#qrJar = null;
    this.#qrInFlight = null;
    this.#qrExchanging = false;
    this.#step(IDLE);
  }
}

function injectWebCookies(jar: CookieJar, cookies: WebLoginCookie[]): void {
  const serialized = cookies.map(cookie => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain.replace(/^\./, ''),
    path: cookie.path || '/',
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    hostOnly: !cookie.domain.startsWith('.'),
    expires: cookie.expiresAt != null
      ? (cookie.expiresAt > 1e11 ? cookie.expiresAt / 1000 : cookie.expiresAt)
      : null,
  }));
  jar.import({ cookies: serialized });
}
