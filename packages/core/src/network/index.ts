import type { SuperJLU } from '../api.ts';
import { isSchoolHost } from '../allowlist.ts';
import type { HostBridge } from '../host.ts';
import type { Clock, Route } from '../internal.ts';
import { anonymousGet } from './public-http.ts';

const targets = [
  ['统一身份认证', 'https://auth.imnu.edu.cn/auth/cas/login'],
  ['本科教务系统', 'https://jwxt.imnu.edu.cn/'],
  ['教务处官网', 'https://jwc.imnu.edu.cn/'],
  ['内师大主页', 'https://www.imnu.edu.cn/'],
] as const;

export const campusReachable = (items: { name: string; ok: boolean }[]) =>
  items.some(item => item.ok && (item.name === targets[1][0] || item.name === targets[2][0]));

interface Context {
  host: HostBridge; clock: Clock;
  setRoute: (r: Route) => Promise<void>;
  simulatorBase?: string;
}

const schoolHttps = (url: URL) => url.protocol === 'https:' && isSchoolHost(url.hostname);

export function createNetworkModule({ host, setRoute, simulatorBase }: Context): SuperJLU['network'] {
  return {
    async check() {
      const items = await Promise.all(targets.map(async ([name, url]) => {
        const started = performance.now();
        try {
          const r = await anonymousGet(host, url, [], 6000, schoolHttps, simulatorBase);
          return { name, ok: r.status >= 200 && r.status < 400, ms: Math.round(performance.now() - started), detail: `HTTP ${r.status}` };
        } catch (cause) {
          const code = (cause as { code?: string } | null)?.code;
          const detail = code === 'timeout' ? '连接超时' : code === 'tls' ? 'HTTPS 连接失败' : '暂时无法连接';
          return { name, ok: false, ms: Math.round(performance.now() - started), detail };
        }
      }));
      return { items };
    },
    setRoute,
  };
}
