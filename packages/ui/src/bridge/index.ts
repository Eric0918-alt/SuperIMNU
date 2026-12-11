// 运行时识别宿主并创建对应的 HostBridge 适配器（仅 macOS WKWebView + 本地调试 Mock）。
import type { AppInfo, HostBridge } from '../types.ts';
import { hasWebkitHost, createWebkitHost } from './webkit.ts';

export type HostKind = 'webkit' | 'mock';

export function detectHostKind(w: Window = window): HostKind {
  if (hasWebkitHost(w)) return 'webkit';
  return 'mock';
}

/** mock 宿主按需加载（生产宿主不下载这段代码）。 */
export async function createHost(kind: HostKind, onSafeArea?: (s: AppInfo['safeArea']) => void): Promise<HostBridge> {
  if (kind === 'webkit') return createWebkitHost(window, onSafeArea);
  return (await import('./mock.ts')).createMockHost();
}
