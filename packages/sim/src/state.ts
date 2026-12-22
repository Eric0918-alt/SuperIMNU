// 内师大模拟器可变状态（扫码会话、CAS 票据、教务会话），reset 时整体重建。
import { rng, type Rng } from './rng.ts';
import type { World, Account } from './world.ts';

export interface QrSession {
  shortId: string;
  confirmed: boolean;
  expired: boolean;
  studentId: string;
  created: number;
}

export interface JwxtSession {
  id: string;
  studentId: string;
  created: number;
}

export interface SimOptions {
  rttMs: number;
  rttByHost: Record<string, number>;
  bandwidthKBps: number | null;
  connectRtts: number;
  errorRate: number;
  errorMode: 'status' | 'reset';
  failPaths: string[];
  rateLimit: { windowMs: number; max: number } | null;
  seed: number;
}

export const DEFAULTS: SimOptions = {
  rttMs: 10,
  rttByHost: {},
  bandwidthKBps: null,
  connectRtts: 0,
  errorRate: 0,
  errorMode: 'status',
  failPaths: [],
  rateLimit: null,
  seed: 20261207,
};

export class SimState {
  qr = new Map<string, QrSession>();
  tickets = new Map<string, { studentId: string; used: boolean }>();
  jwxt = new Map<string, JwxtSession>();
  errRng: Rng;
  idRng: Rng;
  seq = 0;
  public world: World;
  public opts: SimOptions;

  constructor(world: World, opts: SimOptions) {
    this.world = world;
    this.opts = opts;
    this.errRng = rng(opts.seed ^ 0xe11);
    this.idRng = rng(opts.seed ^ 0x1d);
  }

  id(prefix: string, n = 16): string {
    const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let s = '';
    for (let i = 0; i < n; i++) s += a[this.idRng.int(0, a.length - 1)];
    return `${prefix}${++this.seq}-${s}`;
  }

  account(studentId?: string): Account {
    return (studentId ? this.world.accounts.find(a => a.studentId === studentId) : undefined) ?? this.world.accounts[0]!;
  }
}
