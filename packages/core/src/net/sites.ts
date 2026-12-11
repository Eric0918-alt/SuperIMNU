import type { Route, Site } from '../internal.ts';
import { parseUrl } from './url.ts';

export const CAS_ORIGIN = 'https://auth.imnu.edu.cn';
export const CAS_BASE = CAS_ORIGIN + '/auth';
export const CAS_LOGIN = CAS_BASE + '/cas/login';
export const IEDU_ORIGIN = 'https://jwxt.imnu.edu.cn';
export const CAS_SERVICE = IEDU_ORIGIN + '/admin/caslogin';
export const PORTAL = IEDU_ORIGIN + '/admin/';
export const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
export const VPN_SERVICE = PORTAL;

export function isVpnHost(_host: string): boolean {
  return false;
}

export function isProxiedHost(_host: string): boolean {
  return false;
}

export function routeUrl(url: string | URL, _route: Route): URL {
  return url instanceof URL ? url : (parseUrl(url) ?? new URL(IEDU_ORIGIN));
}

export function canonicalUrl(url: URL, _route?: Route): URL {
  return url;
}

export function casLoginUrl(service: string): string {
  return CAS_LOGIN + '?service=' + encodeURIComponent(service);
}

export function emapIndex(app: string): string {
  return IEDU_ORIGIN + '/admin/' + app;
}

export function siteFor(url: URL): Site | undefined {
  switch (url.hostname) {
    case 'auth.imnu.edu.cn': return 'cas';
    case 'jwxt.imnu.edu.cn': return 'jwxt';
    case 'jwc.imnu.edu.cn':
    case 'www.imnu.edu.cn': return 'oa';
    case 'lib.imnu.edu.cn': return 'lib';
    default: return undefined;
  }
}

export function isCasLogin(url: URL): boolean {
  return url.hostname === 'auth.imnu.edu.cn' && /^\/auth\/(?:cas\/login|oauth\/login)/i.test(url.pathname);
}

export async function looksLikeLogin(url: URL, text: string): Promise<boolean> {
  if (isCasLogin(url)) return true;
  if (url.hostname === 'jwxt.imnu.edu.cn' && /^\/admin\/(?:login|caslogin)\b/i.test(url.pathname)) return true;
  const head = text.slice(0, 8192).replace(/^\s+/, '');
  if (!head.includes('<') || head.startsWith('{') || head.startsWith('[')) return false;
  return /统一身份认证中心|wechatWorkQrCode|login_type_render/.test(head);
}

export function looksLikeVpnLogin(_url: URL, _text: string): boolean {
  return false;
}
