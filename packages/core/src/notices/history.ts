// 学院/机关通知历史回溯（博达站群 ID 区间限速探测 + 互联网档案馆 Wayback CDX 可选补充）。
import type { BackfillRange, NoticeItem, NoticeSource } from '../api.ts';
import type { Article } from './article.ts';
import type { StrideSegment } from './catalog.ts';
import { extractBodaNumericId, parseBodaArticleMeta, parseCollegeList } from './college.ts';

export interface ScanState {
  channel: NoticeSource;
  range: BackfillRange;
  high: number;
  low: number;
  /** 下一个待探测的候选索引（在 buildCandidateIds(high, low, segments) 中的下标）。 */
  cursor: number;
  total: number;
  scanned: number;
  found: number;
  liveCount?: number;
  delistedCount?: number;
  waybackFound: number;
  done: boolean;
  updatedAt: string;
  highWaterMark?: number;
}

export interface ProbedResponse {
  status: number;
  html: string;
}

export interface DiscoveredNotice {
  item: NoticeItem;
  article?: Article;
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

/** 根据已观察到的文章 ID 推断步长与余数；样本不足或无统一规律时回退步长 1。 */
export function detectStride(ids: readonly number[]): { step: number; residue: number } {
  const sorted = [...new Set(ids.filter(n => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b);
  if (sorted.length < 2) return { step: 1, residue: 0 };
  let step = 0;
  for (let i = 1; i < sorted.length; i++) {
    step = gcd(step, sorted[i]! - sorted[i - 1]!);
    if (step === 1) break;
  }
  if (step <= 1) return { step: 1, residue: 0 };
  if (step > 10) {
    if (step % 10 === 0) step = 10;
    else return { step: 1, residue: 0 };
  }
  const residue = ((sorted[0]! % step) + step) % step;
  return { step, residue };
}

/**
 * 按分段步长生成从 high 到 low 严格降序的候选文章 ID 列表。
 * 例如 cs.imnu.edu.cn：[1000..1999 步长 1] ∪ [2004..high 步长 10 余 4]。
 */
export function buildCandidateIds(high: number, low: number, segments: readonly StrideSegment[]): number[] {
  if (high < low) return [];
  const effective: readonly StrideSegment[] = segments.length
    ? segments
    : [{ low, high, step: 1, residue: 0 }];
  const set = new Set<number>();
  for (const seg of effective) {
    const step = Math.max(1, Math.floor(seg.step));
    const residue = ((seg.residue % step) + step) % step;
    const segLow = Math.max(low, seg.low);
    const segHigh = Math.min(high, seg.high ?? high);
    if (segHigh < segLow) continue;
    // 找到 <= segHigh 且同余 residue 的最大整数
    const rem = ((segHigh % step) + step) % step;
    let id = segHigh - ((rem - residue + step) % step);
    while (id >= segLow) {
      set.add(id);
      id -= step;
    }
  }
  return [...set].sort((a, b) => b - a);
}

/** 计算指定时间范围的截止日期 YYYY-MM-DD（'all' 返回 null）。 */
export function cutoffDateForRange(range: BackfillRange, now: Date): string | null {
  if (range === 'all') return null;
  const years = range === '1y' ? 1 : 2;
  const d = new Date(now.getTime());
  d.setFullYear(d.getFullYear() - years);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 将 Wayback 展示链接转为原始未注入工具栏的 HTML 抓取地址（加 id_ 标记）。 */
export function rawWaybackUrl(archiveUrl: string): string {
  return archiveUrl.replace(/(https?:\/\/web\.archive\.org\/web\/\d{14})(?:[a-z_]{0,6})?\//i, '$1id_/');
}

export interface CdxRow {
  timestamp: string;
  original: string;
}

/** 解析 Wayback CDX JSON 响应（第 0 行为表头 ["timestamp","original"]）。 */
export function parseCdxRows(jsonText: string): CdxRow[] {
  let parsed: unknown;
  try { parsed = JSON.parse(jsonText); } catch { return []; }
  if (!Array.isArray(parsed) || parsed.length < 2) return [];
  const header = parsed[0];
  if (!Array.isArray(header)) return [];
  const tsIdx = header.indexOf('timestamp');
  const origIdx = header.indexOf('original');
  if (tsIdx < 0 || origIdx < 0) return [];
  const out: CdxRow[] = [];
  for (let i = 1; i < parsed.length; i++) {
    const row = parsed[i];
    if (!Array.isArray(row)) continue;
    const timestamp = String(row[tsIdx] ?? '');
    const original = String(row[origIdx] ?? '');
    if (/^\d{14}$/.test(timestamp) && /^https?:\/\//i.test(original)) {
      out.push({ timestamp, original });
    }
  }
  return out;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const onAbort = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface BodaScanOptions {
  channel: NoticeSource;
  channelName: string;
  origin: string;
  columnId: number;
  candidates: readonly number[];
  startIndex: number;
  knownIds: ReadonlySet<number>;
  liveIds?: ReadonlySet<number>;
  cutoffDate: string | null;
  ratePerSecond: number;
  signal?: AbortSignal;
  fetchPage: (url: string) => Promise<ProbedResponse>;
  onFound: (found: DiscoveredNotice) => Promise<void> | void;
  onProgress: (info: { cursor: number; scanned: number; foundDelta: number; done: boolean }) => Promise<void> | void;
}

/**
 * 限速、可中断、可续扫的博达栏目历史文章 ID 探测器。
 * 跳过已知 ID（不发网络请求）；遇到连续多篇早于 cutoffDate 的文章时提前收尾。
 */
export async function scanBodaHistory(opts: BodaScanOptions): Promise<{
  cursor: number;
  scanned: number;
  found: number;
  done: boolean;
}> {
  const minInterval = opts.ratePerSecond > 0 ? Math.ceil(1000 / opts.ratePerSecond) : 0;
  let cursor = Math.max(0, Math.min(opts.startIndex, opts.candidates.length));
  let scanned = cursor;
  let found = 0;
  let olderStreak = 0;
  let lastRequestAt = 0;
  let sinceCheckpoint = 0;
  const keyPrefix = opts.channel.slice(8);

  while (cursor < opts.candidates.length) {
    if (opts.signal?.aborted) {
      await opts.onProgress({ cursor, scanned, foundDelta: 0, done: false });
      return { cursor, scanned, found, done: false };
    }
    const id = opts.candidates[cursor]!;
    cursor++;
    scanned = cursor;

    if (opts.knownIds.has(id)) {
      sinceCheckpoint++;
      if (sinceCheckpoint >= 40) {
        sinceCheckpoint = 0;
        await opts.onProgress({ cursor, scanned, foundDelta: 0, done: false });
      }
      continue;
    }

    if (minInterval > 0 && lastRequestAt > 0) {
      const wait = minInterval - (Date.now() - lastRequestAt);
      if (wait > 0) await sleepAbortable(wait, opts.signal);
      if (opts.signal?.aborted) {
        cursor--;
        scanned = cursor;
        await opts.onProgress({ cursor, scanned, foundDelta: 0, done: false });
        return { cursor, scanned, found, done: false };
      }
    }

    const url = `${opts.origin}/info/${opts.columnId}/${id}.htm`;
    lastRequestAt = Date.now();
    const res = await opts.fetchPage(url);
    sinceCheckpoint++;

    let foundDelta = 0;
    if (res.status >= 200 && res.status < 300 && res.html) {
      const meta = parseBodaArticleMeta(res.html, url);
      if (meta) {
        const isLive = opts.liveIds ? opts.liveIds.has(id) : false;
        const item: NoticeItem = {
          id: `${keyPrefix}:${opts.columnId}-${id}`,
          source: opts.channel,
          title: meta.title,
          dept: opts.channelName,
          publishedAt: meta.publishedAt,
          pinned: false,
          url,
          read: false,
          matched: [],
          listed: isLive,
          origin: isLive ? 'list' : 'scan',
        };
        await opts.onFound({ item, article: meta.article });
        found++;
        foundDelta = 1;
        if (opts.cutoffDate && meta.publishedAt) {
          if (meta.publishedAt.slice(0, 10) < opts.cutoffDate) olderStreak++;
          else olderStreak = 0;
        }
      }
    }

    if (opts.cutoffDate && olderStreak >= 5) {
      await opts.onProgress({ cursor: opts.candidates.length, scanned: opts.candidates.length, foundDelta, done: true });
      return { cursor: opts.candidates.length, scanned: opts.candidates.length, found, done: true };
    }

    if (foundDelta > 0 || sinceCheckpoint >= 12) {
      sinceCheckpoint = 0;
      await opts.onProgress({ cursor, scanned, foundDelta, done: false });
    }
  }

  await opts.onProgress({ cursor: opts.candidates.length, scanned: opts.candidates.length, foundDelta: 0, done: true });
  return { cursor: opts.candidates.length, scanned: opts.candidates.length, found, done: true };
}

export interface WaybackScanOptions {
  channel: NoticeSource;
  channelName: string;
  listUrl: string;
  columnId: number;
  knownIds: ReadonlySet<number>;
  ratePerSecond: number;
  signal?: AbortSignal;
  fetchUrl: (url: string) => Promise<ProbedResponse>;
  onFound: (found: DiscoveredNotice) => Promise<void> | void;
}

/**
 * 可选互联网档案馆补充：通过 web.archive.org CDX 接口查询该栏目历史列表快照与已存档文章页，
 * 补回原站已彻底删除的文章。若档案馆不可用/超时/503，返回 unavailable 而不抛错。
 */
export async function scanWaybackSupplement(opts: WaybackScanOptions): Promise<{
  found: number;
  status: 'ok' | 'unavailable';
}> {
  const u = new URL(opts.listUrl);
  const host = u.hostname;
  const listPath = u.pathname;
  const minInterval = opts.ratePerSecond > 0 ? Math.ceil(1000 / Math.min(opts.ratePerSecond, 1.5)) : 0;
  const keyPrefix = opts.channel.slice(8);
  const seen = new Set<number>(opts.knownIds);
  let found = 0;
  let anyCdxOk = false;

  const safeFetch = async (url: string): Promise<ProbedResponse | null> => {
    if (opts.signal?.aborted) return null;
    try {
      return await opts.fetchUrl(url);
    } catch {
      return null;
    }
  };

  // 1. 查询该栏目列表页的历史快照（每半年/月去重，最多取 10 份最新快照）
  const listCdxUrl = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(host + listPath)}&output=json&filter=statuscode:200&collapse=timestamp:6&fl=timestamp,original&limit=10`;
  const listCdx = await safeFetch(listCdxUrl);
  if (listCdx && listCdx.status >= 200 && listCdx.status < 300) {
    anyCdxOk = true;
    const snapshots = parseCdxRows(listCdx.html).reverse();
    for (const snap of snapshots) {
      if (opts.signal?.aborted) break;
      await sleepAbortable(minInterval, opts.signal);
      if (opts.signal?.aborted) break;
      const rawUrl = `https://web.archive.org/web/${snap.timestamp}id_/${snap.original}`;
      const res = await safeFetch(rawUrl);
      if (!res || res.status < 200 || res.status >= 300 || !res.html) continue;
      const items = parseCollegeList(res.html, opts.channel, opts.listUrl);
      for (const item of items) {
        const parsed = extractBodaNumericId(item);
        if (!parsed || seen.has(parsed.articleId)) continue;
        seen.add(parsed.articleId);
        const archiveUrl = `https://web.archive.org/web/${snap.timestamp}/${item.url}`;
        await opts.onFound({
          item: { ...item, listed: false, origin: 'wayback', archiveUrl },
        });
        found++;
      }
    }
  }

  // 2. 查询该栏目文章页 info/<columnId>/* 的 CDX 存档记录
  const artCdxUrl = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(`${host}/info/${opts.columnId}/*`)}&output=json&filter=statuscode:200&collapse=urlkey&fl=timestamp,original&limit=200`;
  const artCdx = await safeFetch(artCdxUrl);
  if (artCdx && artCdx.status >= 200 && artCdx.status < 300) {
    anyCdxOk = true;
    const rows = parseCdxRows(artCdx.html).reverse();
    let fetchedCount = 0;
    for (const row of rows) {
      if (opts.signal?.aborted || fetchedCount >= 40) break;
      const m = /info\/(\d+)\/(\d+)\.htm/i.exec(row.original);
      if (!m) continue;
      const col = Number(m[1]), aid = Number(m[2]);
      if (col !== opts.columnId || seen.has(aid)) continue;
      seen.add(aid);
      fetchedCount++;
      await sleepAbortable(minInterval, opts.signal);
      if (opts.signal?.aborted) break;
      const rawUrl = `https://web.archive.org/web/${row.timestamp}id_/${row.original}`;
      const res = await safeFetch(rawUrl);
      if (!res || res.status < 200 || res.status >= 300 || !res.html) continue;
      const canonicalUrl = `https://${host}/info/${col}/${aid}.htm`;
      const meta = parseBodaArticleMeta(res.html, canonicalUrl);
      if (!meta) continue;
      const archiveUrl = `https://web.archive.org/web/${row.timestamp}/${canonicalUrl}`;
      const item: NoticeItem = {
        id: `${keyPrefix}:${col}-${aid}`,
        source: opts.channel,
        title: meta.title,
        dept: opts.channelName,
        publishedAt: meta.publishedAt,
        pinned: false,
        url: canonicalUrl,
        read: false,
        matched: [],
        listed: false,
        origin: 'wayback',
        archiveUrl,
      };
      await opts.onFound({ item, article: meta.article });
      found++;
    }
  }

  return { found, status: anyCdxOk ? 'ok' : 'unavailable' };
}
