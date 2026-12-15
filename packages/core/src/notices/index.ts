import { canonicalNoticeRules, subscriptionKey } from './subscriptions.ts';
import { flatMap, fromEntries, settleAll } from '../compat.ts';
import type { BackfillOptions, BackfillProgress, NoticeChannel, NoticeDetail, NoticeItem, NoticeMatch, NoticeQuery, NoticeSource, Subscription, SuperJLU } from '../api.ts';
import type { HostBridge } from '../host.ts';
import { NetworkError, ParseError, SessionExpiredError } from '../internal.ts';
import type { Clock, Persist, Response, SchoolClient } from '../internal.ts';
import { anonymousGet, decodeBase64, encodeBase64 } from '../network/public-http.ts';
import { cleanHtml, httpUrl, imageLinks, legacyAttachment, mergeAttachments } from './article.ts';
import type { Article, Attachment } from './article.ts';
import { collegeChannels, extractBodaNumericId, extractSiteMaxArticleId, parseBodaPager, parseCollegeDetail, parseCollegeList, restoreCollegeIdentity } from './college.ts';
import { DEFAULT_NOTICE_CHANNELS } from './catalog.ts';
import { canonicalChannel, noticeCatalog, noticeChannels, noticeMatchesText, noticeSource, oaChannel } from './channels.ts';
import { buildCandidateIds, cutoffDateForRange, detectStride, rawWaybackUrl, scanBodaHistory, scanWaybackSupplement } from './history.ts';
import type { ProbedResponse, ScanState } from './history.ts';
import { cachedOaTime, isOaImage, OA_BASE, OA_CHANNEL, OA_LIST, oaDetailUrl, oaNeedsLogin, parseOaDetail, parseOaList,
  safeOaAttachment, safeOaUrl, shanghaiTime } from './oa.ts';
import { isSchoolHost, upgradeSchoolUrl } from '../allowlist.ts';
import { portableGbDecoder } from '../net/response.ts';
import type { TransportOptions } from '../net/transport.ts';

interface Context {
  client: SchoolClient; persist: Persist; clock: Clock; host: HostBridge;
  /** The integrating core supplies the current preference on each refresh. */
  noticeChannels?: () => NoticeSource[];
  simulatorBase?: string;
  requireCurrent?: () => void;
  readCache?: () => NoticeCache;
  subscriptionId?: () => string;
  commitCache?: (reduce: NoticeReduction, removedId?: string) => Promise<void>;
}

export interface NoticeCache {
  items: NoticeItem[];
  subscriptions: Subscription[];
  details: Record<string, CachedArticle>;
  pins_verified: Record<string, boolean>;
  oaChannelById: Record<string, string>;
  nextSubscription: number;
  oaMembership?: Record<string, string[]>;
  oaNames?: Record<string, string>;
  /** 各 OA 栏目「加载更多」已经翻到的页（随缓存保存）与来源是否还有下一页。 */
  oaPages?: Record<string, OaPage>;
  seen?: Partial<Record<NoticeChannel, string[]>>;
  matches?: NoticeMatch[];
  claimed?: Record<string, string[]>;
  /** 各学院栏目的历史回溯进度（暂停或重开 App 后可续扫）。 */
  scans?: Partial<Record<NoticeSource, ScanState>>;
}

export type NoticeReduction = (latest: NoticeCache) => NoticeCache;
export type NoticeRefreshResult = { hasMore: boolean } & ({ partial: true; error: unknown } | { partial?: never });
type ChannelRefresh = { reduce: NoticeReduction; found: Set<string>; failure?: { error: unknown } };
type OaPage = { page: number; total: number | null; more: boolean };
type CachedArticle = Article & { oaVersion?: number };

interface LegacyRow {
  id: string; title?: string; dept?: string; time?: string; url?: string; top?: boolean;
  text?: string; html?: string; attachments?: Attachment[]; dv?: number;
}

interface LegacyOa {
  channels_items?: Record<string, LegacyRow[]>;
  pins_verified?: Record<string, boolean>;
  channels_updated?: Record<string, string>;
  updated?: string;
}

const cacheKey = 'notices';
const OA_DETAIL_VERSION = 2;
const COLLEGE_MAX_BYTES = 2_000_000;
const MORE_LIMIT = 10;
const oaOrigin = new URL(OA_BASE).origin;
const referer = { Referer: OA_BASE };
const accept: [string, string][] = [
  ['Accept', 'text/html,application/xhtml+xml,image/*,*/*'],
  ['Accept-Language', 'zh-CN,zh;q=0.9'],
  ['User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) SuperIMNU/1.0'],
];
const descending = (a: string, b: string) => a === b ? 0 : a > b ? -1 : 1;
const articleKey = (item: NoticeItem) => restoreCollegeIdentity(item).id;
const isOa = (channel: string) => channel === 'oa' || /^oa:\d+$/.test(channel);

export function scanStateToProgress(scan: ScanState, running = false): BackfillProgress {
  return {
    channel: scan.channel,
    running,
    range: scan.range,
    scanned: scan.scanned,
    total: scan.total,
    found: scan.found,
    liveCount: scan.liveCount,
    delistedCount: scan.delistedCount,
    waybackFound: scan.waybackFound ?? 0,
    done: scan.done,
  };
}

export function claimNoticeMatches(cache: NoticeCache, candidates: NoticeMatch[]) {
  const keys = new Map(cache.subscriptions.map(rule => [rule.id, subscriptionKey(rule)]));
  const claims = new Map<string, Set<string>>();
  for (const [id, articles] of Object.entries(cache.claimed ?? {})) {
    const key = keys.get(id) ?? id;
    claims.set(key, new Set([...claims.get(key) ?? [], ...articles]));
  }
  function articlesFor(key: string) {
    const articles = claims.get(key) ?? new Set<string>();
    claims.set(key, articles);
    return articles;
  }
  for (const item of cache.matches ?? []) {
    const key = keys.get(item.ruleId);
    if (key) articlesFor(key).add(articleKey(item));
  }
  const hits = candidates.filter(item => {
    const key = keys.get(item.ruleId), id = articleKey(item);
    if (!key) return false;
    const seen = articlesFor(key);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return { hits, cache: { ...cache, matches: [...hits, ...cache.matches ?? []].slice(0, 300),
    claimed: fromEntries([...claims].map(([key, seen]) => [key, [...seen]])) } };
}

export function noticeOrder(a: NoticeItem, b: NoticeItem) {
  const byDate = Number(b.pinned) - Number(a.pinned) || descending(a.publishedAt ?? '', b.publishedAt ?? '');
  if (byDate) return byDate;
  const numericId = /^(.*:)?(\d+)$/;
  const an = numericId.exec(a.id), bn = numericId.exec(b.id);
  if (a.source === b.source && an && bn && an[1] === bn[1]) {
    const aa = an[2]!.replace(/^0+/, ''), bb = bn[2]!.replace(/^0+/, '');
    return bb.length - aa.length || descending(aa, bb) || descending(a.id, b.id);
  }
  return descending(a.id, b.id);
}

async function pageText(bytes: Uint8Array, type = ''): Promise<string> {
  const utf8 = new TextDecoder().decode(bytes);
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type + ';' + utf8.slice(0, 2048))?.[1] ?? '';
  return /^(gb18030|gbk|gb2312)$/i.test(charset) || !charset && utf8.includes('\ufffd')
    ? (await portableGbDecoder('gb18030'))(bytes) : utf8;
}

function requireOk(status: number) {
  if (status < 200 || status >= 300) throw new NetworkError('http', '通知请求失败', status);
}

function checkedOaAttachments(entries: Attachment[]): Attachment[] {
  return mergeAttachments(flatMap(entries, entry => {
    const url = safeOaAttachment(entry.url);
    return url ? [{ ...entry, url }] : [];
  }));
}

function imageMime(b: Uint8Array): string {
  if (b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71 && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10) return 'image/png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  const prefix = String.fromCharCode(...b.subarray(0, 12));
  if (prefix.startsWith('GIF87a') || prefix.startsWith('GIF89a')) return 'image/gif';
  if (prefix.startsWith('BM')) return 'image/bmp';
  if (prefix.startsWith('RIFF') && prefix.slice(8) === 'WEBP') return 'image/webp';
  throw new ParseError('notice.image', '返回的内容不是支持的图片');
}

const pause = (ms: number) => ms > 0 ? new Promise<void>(resolve => setTimeout(resolve, ms)) : Promise.resolve();

export function createNoticesModule(ctx: Context) {
  let cache: NoticeCache = { items: [], subscriptions: [], details: Object.create(null), pins_verified: {}, oaChannelById: {}, nextSubscription: 1 };
  let load: Promise<void> | undefined;
  let lastSave = Promise.resolve();
  let watching: Promise<NoticeMatch[]> | undefined;
  let watchingChannel: NoticeChannel | undefined;
  let refreshTask: { key: string; result: Promise<NoticeRefreshResult> } | undefined;
  const pendingDetails = new Map<string, Promise<CachedArticle>>();
  const activeScans = new Map<NoticeSource, { controller: AbortController; progress: BackfillProgress; promise: Promise<BackfillProgress> }>();
  const imageWorkers = [Promise.resolve(), Promise.resolve(), Promise.resolve()];
  let imageRequest = 0;

  const current = () => ctx.readCache?.() ?? cache;
  function init(): Promise<void> {
    if (ctx.readCache) return Promise.resolve();
    return load ??= ctx.persist.get<NoticeCache>(cacheKey).then(saved => {
      if (!saved) return;
      const items = new Map<string, NoticeItem>();
      const details: NoticeCache['details'] = Object.create(null);
      for (const old of saved.items) {
        const identity = restoreCollegeIdentity(old);
        const item = { ...old, id: old.id.length > 1024 ? identity.id : old.id, url: identity.url };
        if (!items.get(identity.id)?.read) items.set(identity.id, item.source === 'oa' &&
          !saved.pins_verified[saved.oaChannelById?.[item.id] ?? OA_CHANNEL] ? { ...item, pinned: false } : item);
        const article = saved.details?.[identity.id] ?? (old.id.length > 1024 ? saved.details?.[old.id] : undefined);
        if (article) details[identity.id] = item.source === 'oa'
          ? { ...article, attachments: checkedOaAttachments(article.attachments) } : article;
      }
      cache = canonicalNoticeRules({ ...saved, oaChannelById: saved.oaChannelById ?? {}, details, items: [...items.values()].sort(noticeOrder) });
    });
  }

  function commit(reduce: NoticeReduction, removedId?: string) {
    ctx.requireCurrent?.();
    if (ctx.commitCache) return ctx.commitCache(reduce, removedId);
    cache = reduce(cache);
    const snapshot = cache;
    const persist = () => ctx.persist.set(cacheKey, snapshot);
    const task = lastSave.then(persist, persist);
    lastSave = task;
    return task;
  }

  async function oaGet(url: string, image = false): Promise<Response> {
    ctx.requireCurrent?.();
    const raw = httpUrl(url, OA_BASE);
    if (!raw) throw new ParseError('notice.oa', 'OA 请求地址无效');
    const start = upgradeSchoolUrl(raw);
    const params = (u: URL) => JSON.stringify(Array.from(u.searchParams).sort());
    const query = params(start);
    const validate = (target: URL) => {
      if (oaNeedsLogin(target)) throw new SessionExpiredError('oa');
      if (target.origin !== oaOrigin || target.username || target.password ||
          !(image ? isOaImage(target) : target.pathname === start.pathname && params(target) === query)) {
        throw new ParseError('notice.oa', 'OA 返回了不支持的请求地址');
      }
    };
    validate(start);
    const options: TransportOptions = { site: 'oa', headers: referer, onRedirect: validate, ...(image && { maxBytes: COLLEGE_MAX_BYTES }) };
    const response = await ctx.client.request('GET', start.href, options);
    validate(new URL(response.url));
    requireOk(response.status);
    return response;
  }

  async function oaPage(url: string): Promise<string> {
    const response = await oaGet(url);
    const html = await pageText(response.bytes(), response.headers.get('content-type')?.[0]);
    if (oaNeedsLogin(new URL(response.url), html)) throw new SessionExpiredError('oa');
    return html;
  }

  function allowPublicRedirect(target: URL) {
    return (u: URL) => {
      if (u.protocol !== 'https:') return false;
      if (u.origin === target.origin) return true;
      if (isSchoolHost(target.hostname) && isSchoolHost(u.hostname)) return true;
      if (target.hostname === 'web.archive.org' && u.hostname === 'web.archive.org') return true;
      return false;
    };
  }

  async function readCollege(url: string, timeout: number) {
    ctx.requireCurrent?.();
    const target = upgradeSchoolUrl(new URL(url));
    const r = await anonymousGet(ctx.host, target.href, accept, timeout,
      allowPublicRedirect(target), ctx.simulatorBase, COLLEGE_MAX_BYTES);
    requireOk(r.status);
    return r;
  }

  async function probePublicPage(url: string, timeout: number): Promise<ProbedResponse> {
    ctx.requireCurrent?.();
    const target = upgradeSchoolUrl(new URL(url));
    const r = await anonymousGet(ctx.host, target.href, accept, timeout,
      allowPublicRedirect(target), ctx.simulatorBase, COLLEGE_MAX_BYTES);
    if (r.status >= 200 && r.status < 300) {
      const type = r.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1];
      return { status: r.status, html: await pageText(decodeBase64(r.body), type) };
    }
    return { status: r.status, html: '' };
  }

  function ruleHits(rule: Subscription, item: NoticeItem, channel: NoticeChannel, body: string) {
    if (rule.channel && channel !== rule.channel || rule.sources !== 'all' && !rule.sources.includes(item.source) ||
        rule.depts?.length && !rule.depts.some(dept => item.dept.includes(dept))) return [];
    return (rule.keywords ?? [rule.keyword]).filter(word => noticeMatchesText(item, word) || body.includes(word));
  }

  function matchedRules(cache: NoticeCache, item: NoticeItem, channel: NoticeChannel, body = '') {
    return cache.subscriptions.filter(rule => (!rule.channel || inChannel(cache, item, rule.channel)) &&
      ruleHits(rule, item, rule.channel ?? channel, body).length).map(rule => rule.id);
  }

  async function refreshOa(more: boolean, channel = OA_CHANNEL, pages = 5, keyword = '', explicit = false): Promise<ChannelRefresh> {
    const previous = current().oaPages?.[channel];
    if (more && previous && !previous.more) return { reduce: (latest: NoticeCache) => latest, found: new Set<string>() };
    const start = more ? (previous?.page ?? 0) + 1 : 1;
    const cached = more && !keyword ? new Set(current().items.map(articleKey)) : undefined;
    const limit = cached ? Math.max(pages, MORE_LIMIT) : pages;
    let fresh = 0;
    const items = new Map<string, NoticeItem>();
    const channelIds: Record<string, string> = {};
    const names: Record<string, string> = {};
    let cursor = start - 1;
    let next = true;
    let verified = false;
    let total = more ? previous?.total ?? null : null;
    let failure: ChannelRefresh['failure'];
    try {
      for (let n = start; n < start + limit && next && fresh < pages; n++) {
        const params = new URLSearchParams();
        params.append(keyword ? 'searchId' : 'channelId', keyword || channel);
        if (!keyword || n > 1) params.append('startPage', String(n));
        const data = parseOaList(await oaPage(OA_LIST + '?' + params), ctx.clock.now());
        Object.assign(names, data.channels);
        const before = items.size;
        let found = !cached;
        for (const row of data.items) {
          if (!row.id || !row.url || items.has(row.id) || keyword && explicit && row.channel && row.channel !== channel) continue;
          const { id, title, dept, publishedAt, pinned } = row;
          if (!cached?.has(id)) found = true;
          channelIds[id] = keyword ? row.channel || channel : channel;
          items.set(id, { id, title, dept, publishedAt, source: 'oa', url: oaDetailUrl(id, row.channel || channel),
            pinned: !keyword && n === 1 && pinned, read: false, matched: [] });
        }
        if (n === 1) verified = !keyword && items.size > 0;
        if (found) fresh++;
        cursor = n;
        if (data.totalPages !== null) total = Math.max(total ?? 0, data.totalPages);
        next = total === null ? data.items.length > 0 : n < total;
        if (total === null && next && before === items.size) break;
      }
    } catch (error) {
      if (cursor < start) throw error;
      failure = { error };
    }
    const found = new Set(items.keys());
    const reduce: NoticeReduction = latest => {
      if (cursor < start) return latest;
      const membership = { ...latest.oaMembership };
      for (const [id, entry] of Object.entries(channelIds)) membership[id] = [...new Set([
        ...(membership[id] ?? (latest.oaChannelById[id] ? [latest.oaChannelById[id]!] : [])), entry,
      ])];
      const prior = latest.oaPages?.[channel], page = more ? Math.max(prior?.page ?? 0, cursor) : cursor;
      const cache = { ...latest, oaChannelById: { ...latest.oaChannelById, ...channelIds }, oaMembership: membership,
        oaNames: { ...latest.oaNames, ...names },
        pins_verified: verified ? { ...latest.pins_verified, [channel]: true } : latest.pins_verified,
        ...(!keyword && { oaPages: { ...latest.oaPages, [channel]: { page, total,
          more: total === null ? page > cursor ? prior!.more : next : page < total } } }) };
      return merge(cache, canonicalChannel(`oa:${channel}`), [...items.values()], verified);
    };
    return { reduce, found, failure };
  }

  function inChannel(cache: NoticeCache, item: NoticeItem, channel: NoticeChannel) {
    if (noticeSource(channel) !== item.source) return false;
    if (item.source !== 'oa') return true;
    const id = oaChannel(channel);
    return cache.oaMembership?.[item.id]?.includes(id) ?? (cache.oaChannelById[item.id] ?? OA_CHANNEL) === id;
  }

  function merge(cache: NoticeCache, channel: NoticeChannel, added: NoticeItem[], verified = false, markDelisted = false) {
    const old = new Map(cache.items.map(i => [articleKey(i), i]));
    const publicIds = new Set(cache.items.map(i => i.id));
    if (verified) for (const [id, item] of old) {
      if (item.source === 'oa' && item.pinned && inChannel(cache, item, channel)) old.set(id, { ...item, pinned: false });
    }
    if (markDelisted) {
      const liveKeys = new Set(added.map(articleKey));
      for (const [id, item] of old) {
        if (inChannel(cache, item, channel) && !liveKeys.has(id)) {
          old.set(id, { ...item, listed: false });
        }
      }
    }
    for (const item of added) {
      const key = articleKey(item);
      const previous = old.get(key);
      const id = previous?.id ?? (publicIds.has(item.id) ? `${item.source.slice(8)}:${item.url}` : item.id);
      publicIds.add(id);
      const listed = item.listed ?? previous?.listed;
      const origin = item.listed === true ? 'list' : (item.origin ?? previous?.origin);
      const archiveUrl = item.archiveUrl ?? previous?.archiveUrl;
      old.set(key, {
        ...item,
        id,
        publishedAt: item.publishedAt ?? previous?.publishedAt ?? null,
        read: previous?.read ?? false,
        pinned: item.pinned || (!verified && !!previous?.pinned),
        ...(listed !== undefined && { listed }),
        ...(origin !== undefined && { origin }),
        ...(archiveUrl !== undefined && { archiveUrl }),
      });
    }
    const items = [...old.values()].map(item => inChannel(cache, item, channel) ? { ...item,
      matched: matchedRules(cache, item, channel, cache.details[articleKey(item)]?.text),
    } : item);
    return { ...cache, items: items.sort(noticeOrder) };
  }

  async function refreshChannel(channel: NoticeChannel, more: boolean, pages?: number, keyword = '', explicit = false): Promise<ChannelRefresh> {
    if (isOa(channel)) return refreshOa(more, oaChannel(channel), pages, keyword, explicit);
    const c = collegeChannels.get(channel as NoticeSource);
    if (!c || c.parser === 'link' || more) return { reduce: (latest: NoticeCache) => latest, found: new Set<string>() };
    const r = await readCollege(c.url, 12_000);
    const type = r.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1];
    const html1 = await pageText(decodeBase64(r.body), type);
    const byId = new Map<string, NoticeItem>();
    for (const item of parseCollegeList(html1, channel as NoticeSource, c.url)) {
      byId.set(articleKey(item), item);
    }
    let failure: ChannelRefresh['failure'];
    let complete = true;
    if (c.parser === 'boda') {
      const pager = parseBodaPager(html1, c.url);
      const extraUrls = pages !== undefined ? pager.pageUrls.slice(0, Math.max(0, pages - 1)) : pager.pageUrls;
      if (pages !== undefined && extraUrls.length < pager.pageUrls.length) complete = false;
      for (const pageUrl of extraUrls) {
        await pause(80);
        try {
          const pr = await readCollege(pageUrl, 12_000);
          const pType = pr.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1];
          const pHtml = await pageText(decodeBase64(pr.body), pType);
          for (const item of parseCollegeList(pHtml, channel as NoticeSource, pageUrl)) {
            const key = articleKey(item);
            if (!byId.has(key)) byId.set(key, item);
          }
        } catch (error) {
          complete = false;
          failure = { error };
          break;
        }
      }
    }
    const items = [...byId.values()];
    return {
      reduce: (latest: NoticeCache) => merge(latest, channel, items, false, complete && items.length > 0),
      found: new Set(items.map(articleKey)),
      ...(failure && { failure }),
    };
  }

  async function refreshAll(more: boolean, channel?: NoticeSource): Promise<NoticeRefreshResult> {
    await init();
    const sources = channel
      ? [channel]
      : [...new Set(ctx.noticeChannels?.() ?? [...DEFAULT_NOTICE_CHANNELS])];
    if (!sources.length) return { hasMore: false };
    const results = await settleAll(sources.map(source => refreshChannel(source, more)));
    const completed = flatMap(results, result => result.status === 'fulfilled' ? [result.value] : []);
    if (completed.length) await commit(latest => completed.reduce((cache, result) => result.reduce(cache), latest));
    const error = results.find(r => r.status === 'rejected');
    if (error?.status === 'rejected') throw error.reason;
    const pages = current().oaPages;
    const hasMore = sources.some(source => isOa(source) && !!pages?.[oaChannel(source)]?.more);
    const failure = completed.find(result => result.failure)?.failure;
    if (!failure) return { hasMore };
    if (failure.error instanceof NetworkError) return { hasMore, partial: true, error: failure.error };
    throw failure.error;
  }

  function refresh({ more = false, channel }: { more?: boolean; channel?: NoticeSource } = {}) {
    const key = `${more ? '1' : '0'}:${channel ?? '*'}`;
    if (refreshTask?.key === key) return refreshTask.result;
    const previous = refreshTask?.result;
    const result = (previous ? previous.then(() => refreshAll(more, channel), () => refreshAll(more, channel)) : refreshAll(more, channel))
      .finally(() => { if (refreshTask?.result === result) refreshTask = undefined; });
    refreshTask = { key, result };
    return result;
  }

  async function list(query: NoticeQuery) {
    await init();
    const { channel, keyword = '', more = false, refresh: online = false, pages = 5 } = query;
    if (!Number.isSafeInteger(pages) || pages < 1) throw new ParseError('notice.channel', '页数须为正整数');
    const search = noticeSource(channel) === 'oa' ? keyword.trim() : '';
    if (online || more) {
      const result = await refreshChannel(channel, more, pages, search, true);
      await commit(result.reduce);
      if (result.failure) throw result.failure.error;
      if (search) return current().items.filter(item => result.found.has(articleKey(item)));
    }
    const cache = current();
    return cache.items.filter(item => inChannel(cache, item, channel) && noticeMatchesText(item, keyword.trim()));
  }

  function watch(channel?: NoticeChannel) {
    if (channel) channel = canonicalChannel(channel);
    if (watching && channel === watchingChannel) return watching;
    const before = watching;
    const task = (before ? before.then(() => runWatch(channel), () => runWatch(channel)) : runWatch(channel))
      .finally(() => { if (watching === task) watching = undefined; });
    watching = task;
    watchingChannel = channel;
    return task;
  }

  async function runWatch(channel?: NoticeChannel) {
    await init();
    const subscribed = flatMap(current().subscriptions, rule => rule.channel ? [rule.channel] : rule.sources === 'all' ?
      ctx.noticeChannels?.() ?? [...DEFAULT_NOTICE_CHANNELS] : rule.sources);
    const targets = [...new Set(channel ? [channel] : subscribed.length ? subscribed : [...DEFAULT_NOTICE_CHANNELS])];
    const at = shanghaiTime(ctx.clock.now());
    let hits: NoticeMatch[] = [];
    for (const target of targets) {
      const result = await refreshChannel(target, false, 1);
      let claimed: NoticeMatch[] = [];
      await commit(latest => {
        let cache = result.reduce(latest);
        if (result.failure) return cache;
        const earlier = cache.seen?.[target], known = new Set(earlier);
        const fresh = cache.items.filter(item => result.found.has(articleKey(item)) && !known.has(item.id));
        cache = { ...cache, seen: { ...cache.seen, [target]: [...fresh.map(item => item.id), ...known] } };
        const candidates: NoticeMatch[] = [];
        if (earlier) for (const item of fresh) {
          const body = cache.details[articleKey(item)]?.text ?? '';
          for (const rule of cache.subscriptions) {
            const words = ruleHits(rule, item, target, body);
            if (words.length) candidates.push({ ...item, ruleId: rule.id, keywordsHit: words, matchedAt: at });
          }
        }
        const claim = claimNoticeMatches(cache, candidates);
        claimed = claim.hits;
        return claim.cache;
      });
      if (result.failure) throw result.failure.error;
      hits = [...hits, ...claimed];
      ctx.requireCurrent?.();
      await settleAll(claimed.map(item => ctx.host.notify.show({ id: 'notice:' + item.ruleId + ':' + item.id,
        title: '新通知：' + item.keywordsHit.join(' / '), body: item.title, threadId: 'notices', deepLink: 'superjlu://tab/notices' })));
    }
    return hits;
  }

  async function fetchDetail(item: NoticeItem): Promise<CachedArticle> {
    const key = articleKey(item);
    let found: Article;
    if (item.source === 'oa') {
      const channel = httpUrl(item.url, OA_BASE)?.searchParams.get('channelId');
      const url = oaDetailUrl(item.id, channel || (current().oaChannelById[item.id] ?? OA_CHANNEL));
      found = parseOaDetail(await oaPage(url));
    } else {
      try {
        const r = await readCollege(item.url, 15_000);
        found = parseCollegeDetail(await pageText(decodeBase64(r.body), r.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1]), item.url);
      } catch (liveErr) {
        if (!item.archiveUrl) throw liveErr;
        const wbUrl = rawWaybackUrl(item.archiveUrl);
        const r = await readCollege(wbUrl, 20_000);
        found = parseCollegeDetail(await pageText(decodeBase64(r.body), r.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1]), wbUrl);
      }
    }
    let detail!: CachedArticle;
    await commit(cache => {
      const previous = cache.details[key];
      const attachments = mergeAttachments(found.attachments, previous?.attachments ?? []);
      detail = { html: found.html || previous?.html || '', text: found.text || previous?.text || '',
        images: found.html ? found.images : previous?.images ?? [],
        attachments: item.source === 'oa' ? checkedOaAttachments(attachments) : attachments,
        ...(item.source === 'oa' ? { oaVersion: OA_DETAIL_VERSION } : {}) };
      return { ...cache, details: { ...cache.details, [key]: detail },
        items: cache.items.map(entry => entry.id !== item.id ? entry : { ...entry,
          matched: matchedRules(cache, entry, entry.source, detail.text) }) };
    });
    return detail;
  }

  async function detail(id: string): Promise<NoticeDetail> {
    await init();
    const cache = current();
    const item = cache.items.find(i => i.id === id) ?? cache.items.find(i => articleKey(i) === id);
    if (!item) throw new ParseError('notice.detail', '本地没有这条通知');
    let article = cache.details[articleKey(item)];
    if (item.url && (!article?.html || item.source === 'oa' && (article.oaVersion ?? 0) < OA_DETAIL_VERSION)) {
      let pending = pendingDetails.get(id);
      if (!pending) {
        pending = fetchDetail(item).finally(() => pendingDetails.delete(id));
        pendingDetails.set(id, pending);
      }
      try {
        article = await pending;
      } catch (error) {
        if (!article?.html && !article?.text && !article?.attachments.length) throw error;
      }
    }
    const latest = current().items.find(i => i.id === id) ?? item;
    return { ...latest, html: article?.html ?? '', text: article?.text ?? '', attachments: article?.attachments ?? [],
      images: (article?.images ?? []).map((url, i) => ({ id: `${id}#${i}`, url })) };
  }

  async function image(id: string) {
    await init();
    const cache = current(), hash = id.lastIndexOf('#');
    const item = cache.items.find(item => item.id === id.slice(0, hash));
    const index = id.slice(hash + 1);
    const url = item && hash >= 0 && /^\d+$/.test(index) ? cache.details[articleKey(item)]?.images[Number(index)] : undefined;
    if (!url) throw new ParseError('notice.image', '未知的通知图片');
    const worker = imageRequest++ % imageWorkers.length;
    const pending = imageWorkers[worker]!.then(async () => {
      const bytes = safeOaUrl(url) ? (await oaGet(url, true)).bytes() : decodeBase64((await readCollege(url, 15_000)).body);
      if (bytes.length > COLLEGE_MAX_BYTES) throw new ParseError('notice.image', '通知图片超过 2 MB');
      return { mime: imageMime(bytes), data: encodeBase64(bytes) };
    });
    imageWorkers[worker] = pending.then(() => {}, () => {});
    return pending;
  }

  function backfillState(channel: NoticeSource): BackfillProgress | null {
    const active = activeScans.get(channel);
    if (active) return { ...active.progress };
    const saved = current().scans?.[channel];
    return saved ? scanStateToProgress(saved, false) : null;
  }

  function cancelBackfill(channel?: NoticeSource) {
    if (channel) {
      activeScans.get(channel)?.controller.abort();
    } else {
      for (const entry of activeScans.values()) entry.controller.abort();
    }
  }

  function backfill(channel: NoticeSource, opts: BackfillOptions = {}): Promise<BackfillProgress> {
    const existing = activeScans.get(channel);
    if (existing) return existing.promise;

    const range = opts.range ?? 'all';
    const resume = opts.resume ?? true;
    const includeWayback = opts.includeWayback ?? false;
    const ratePerSecond = opts.ratePerSecond ?? 2;
    const controller = new AbortController();

    const initialProgress: BackfillProgress = {
      channel, running: true, range, scanned: 0, total: 0, found: 0, waybackFound: 0,
      waybackStatus: includeWayback ? 'idle' : undefined, done: false,
    };

    const run = (async (): Promise<BackfillProgress> => {
      await init();
      const c = collegeChannels.get(channel);
      if (!c || c.parser !== 'boda' || !c.columnId) {
        throw new ParseError('notices.backfill', '该栏目暂不支持历史编号回溯');
      }
      const origin = new URL(c.url).origin;
      const columnId = c.columnId;
      const now = ctx.clock.now();

      // 回溯前先同步该栏目当前官网在榜列表：确保在榜文章全部标为 listed=true 且不重复探测，杜绝把在榜文章误标「已下架」
      const liveIds = new Set<number>();
      try {
        const listRes = await refreshChannel(channel, false);
        await commit(listRes.reduce);
        for (const item of current().items) {
          if (item.source === channel && item.listed !== false) {
            const parsed = extractBodaNumericId(item);
            if (parsed && parsed.columnId === columnId) liveIds.add(parsed.articleId);
          }
        }
      } catch {
        // 列表页临时失败不阻断回溯，仍用已有缓存中 listed===true 的集合校对
        for (const item of current().items) {
          if (item.source === channel && item.listed === true) {
            const parsed = extractBodaNumericId(item);
            if (parsed && parsed.columnId === columnId) liveIds.add(parsed.articleId);
          }
        }
      }

      const channelItems = current().items.filter(i => i.source === channel);
      const knownIds = new Set<number>(liveIds);
      let maxKnown = 0;
      for (const it of channelItems) {
        const parsed = extractBodaNumericId(it);
        if (parsed && parsed.columnId === columnId) {
          knownIds.add(parsed.articleId);
          if (parsed.articleId > maxKnown) maxKnown = parsed.articleId;
        }
      }

      const channelStats = () => {
        let liveCount = 0, delistedCount = 0;
        for (const it of current().items) {
          if (it.source !== channel) continue;
          if (it.listed === false) delistedCount++;
          else liveCount++;
        }
        return { liveCount, delistedCount };
      };

      const prior = current().scans?.[channel];
      const canResume = resume && !!prior && !prior.done && prior.range === range;

      let high = canResume ? prior.high : maxKnown;
      let low = canResume ? prior.low : (c.strides?.length ? Math.min(...c.strides.map(s => s.low)) : 1000);
      if (!canResume) {
        try {
          const homeRes = await probePublicPage(`${origin}/`, 10_000);
          const homeMax = homeRes.html ? extractSiteMaxArticleId(homeRes.html) : null;
          if (homeMax && homeMax > high) high = homeMax;
        } catch {
          // 首页失败不阻断回溯，退回已知最大 ID
        }
        high = high > 0 ? high + 200 : 6000;
        if (prior?.highWaterMark && prior.highWaterMark > high) high = prior.highWaterMark;
      }

      const segments = c.strides?.length
        ? c.strides
        : [{ low, high, ...detectStride([...knownIds]) }];
      const candidates = buildCandidateIds(high, low, segments);
      const startIndex = canResume ? Math.min(prior.cursor, candidates.length) : 0;
      let foundTotal = canResume ? prior.found : 0;
      let waybackTotal = canResume ? (prior.waybackFound ?? 0) : 0;

      const emit = (patch: Partial<BackfillProgress>) => {
        Object.assign(initialProgress, channelStats(), patch);
        opts.onProgress?.({ ...initialProgress });
      };
      emit({ total: candidates.length, scanned: startIndex, found: foundTotal, waybackFound: waybackTotal });

      const saveScan = async (cursor: number, scanned: number, done: boolean) => {
        const stats = channelStats();
        const state: ScanState = {
          channel, range, high, low, cursor, total: candidates.length, scanned,
          found: foundTotal, liveCount: stats.liveCount, delistedCount: stats.delistedCount,
          waybackFound: waybackTotal, done,
          updatedAt: shanghaiTime(ctx.clock.now()),
          highWaterMark: Math.max(high, prior?.highWaterMark ?? 0),
        };
        await commit(latest => ({ ...latest, scans: { ...latest.scans, [channel]: state } }));
      };

      const saveFound = async (item: NoticeItem, article?: Article) => {
        const key = articleKey(item);
        const parsed = extractBodaNumericId(item);
        if (parsed) knownIds.add(parsed.articleId);
        await commit(latest => {
          const merged = merge(latest, channel, [item]);
          if (!article || (!article.html && !article.text && !article.attachments.length)) return merged;
          const prev = merged.details[key];
          const nextDetail: CachedArticle = {
            html: article.html || prev?.html || '',
            text: article.text || prev?.text || '',
            images: article.html ? article.images : prev?.images ?? [],
            attachments: mergeAttachments(article.attachments, prev?.attachments ?? []),
          };
          return {
            ...merged,
            details: { ...merged.details, [key]: nextDetail },
            items: merged.items.map(entry => articleKey(entry) !== key ? entry : {
              ...entry, matched: matchedRules(merged, entry, channel, nextDetail.text),
            }),
          };
        });
      };

      const res = await scanBodaHistory({
        channel,
        channelName: c.name,
        origin,
        columnId,
        candidates,
        startIndex,
        knownIds,
        liveIds,
        cutoffDate: cutoffDateForRange(range, now),
        ratePerSecond,
        signal: controller.signal,
        fetchPage: url => probePublicPage(url, 12_000),
        async onFound({ item, article }) {
          foundTotal++;
          await saveFound(item, article);
        },
        async onProgress({ cursor, scanned, done }) {
          emit({ scanned, found: foundTotal, done });
          await saveScan(cursor, scanned, done);
        },
      });

      if (includeWayback && !controller.signal.aborted) {
        emit({ waybackStatus: 'running' });
        const wb = await scanWaybackSupplement({
          channel,
          channelName: c.name,
          listUrl: c.url,
          columnId,
          knownIds,
          ratePerSecond,
          signal: controller.signal,
          fetchUrl: url => probePublicPage(url, 15_000),
          async onFound({ item, article }) {
            waybackTotal++;
            await saveFound(item, article);
            emit({ waybackFound: waybackTotal });
          },
        });
        emit({ waybackStatus: wb.status, waybackFound: waybackTotal });
        await saveScan(res.cursor, res.scanned, res.done);
      }

      emit({ running: false, scanned: res.scanned, found: foundTotal, waybackFound: waybackTotal, done: res.done });
      return { ...initialProgress };
    })().catch(error => {
      initialProgress.running = false;
      initialProgress.error = error instanceof Error ? error.message : String(error);
      opts.onProgress?.({ ...initialProgress });
      throw error;
    }).finally(() => {
      if (activeScans.get(channel)?.controller === controller) activeScans.delete(channel);
    });

    activeScans.set(channel, { controller, progress: initialProgress, promise: run });
    return run;
  }

  const module = {
    refresh, list, watch,
    async matches(since = '') { await init(); return (current().matches ?? []).filter(item => item.matchedAt > since); },
    catalog: () => noticeCatalog(current().oaNames),
    search(q) {
      const query = q.trim();
      return current().items.filter(i => !query || i.title.includes(query) || i.dept.includes(query));
    },
    detail,
    image,
    markRead(id) {
      if (!current().items.some(i => i.id === id && !i.read)) return;
      void commit(cache => ({ ...cache, items: cache.items.map(i => i.id === id ? { ...i, read: true } : i) })).catch(() => {});
    },
    markAllRead(channel) {
      const target = (i: NoticeItem) => !i.read && (!channel || i.source === channel);
      if (!current().items.some(target)) return;
      void commit(cache => ({ ...cache, items: cache.items.map(i => target(i) ? { ...i, read: true } : i) })).catch(() => {});
    },
    async subscribe(value, sources = 'all', options) {
      const keywords = [...new Set((options?.keywords ?? [value]).map(text => text.trim()).filter(Boolean))];
      const depts = [...new Set((options?.depts ?? []).map(text => text.trim()).filter(Boolean))];
      const keyword = keywords[0] ?? '';
      if (!keyword) throw new ParseError('notices.subscribe', '请输入订阅关键词');
      await init();
      const id = ctx.subscriptionId?.(), createdAt = shanghaiTime(ctx.clock.now());
      let selected!: Subscription;
      await commit(cache => {
        let next = cache.nextSubscription;
        while (cache.subscriptions.some(item => item.id === String(next))) next++;
        const rule: Subscription = { id: id ?? String(next), keyword, sources, createdAt,
          ...(options?.keywords && { keywords }), ...(depts.length && { depts }),
          ...(options?.channel && { channel: canonicalChannel(options.channel) }) };
        const key = subscriptionKey(rule);
        const existing = cache.subscriptions.find(item => subscriptionKey(item) === key);
        selected = existing ?? rule;
        return existing ? cache : { ...cache, nextSubscription: next + 1, subscriptions: [...cache.subscriptions, rule] };
      });
      return selected;
    },
    async unsubscribe(id) {
      await init();
      await commit(cache => ({ ...cache, subscriptions: cache.subscriptions.filter(s => s.id !== id),
        items: cache.items.map(i => i.matched.includes(id) ? { ...i, matched: i.matched.filter(x => x !== id) } : i) }), id);
    },
    channels: noticeChannels,
    backfill,
    cancelBackfill,
    backfillState,
  } satisfies SuperJLU['notices'];

  return Object.assign(module, {
    init, flush: () => lastSave,
    snapshot: () => ({ notices: current().items, subscriptions: current().subscriptions }),
    sourceUrl: (id: NoticeSource) => id === 'oa' ? OA_BASE : collegeChannels.get(id)?.url ?? '',
    async importLegacyOa(legacy: LegacyOa) {
      await init();
      await commit(cache => {
        const byId = new Map(cache.items.map(i => [i.id, i]));
        const details: NoticeCache['details'] = Object.assign(Object.create(null), cache.details);
        const channelIds = { ...cache.oaChannelById };
        const membership = { ...cache.oaMembership };
        for (const [channel, rows] of Object.entries(legacy.channels_items ?? {})) for (const row of rows) {
          if (!/^\d+$/.test(row.id)) continue;
          const url = safeOaUrl(row.url) ? oaDetailUrl(row.id, httpUrl(row.url, OA_BASE)?.searchParams.get('channelId') || channel) : '';
          const prior = channelIds[row.id];
          channelIds[row.id] ??= channel;
          membership[row.id] = [...new Set([...(membership[row.id] ?? (prior ? [prior] : [])), channel])];
          if (!byId.has(row.id)) byId.set(row.id, { id: row.id, source: 'oa', title: row.title ?? '', dept: row.dept ?? '',
            publishedAt: cachedOaTime(row.time ?? '', legacy.channels_updated?.[channel] ?? legacy.updated),
            pinned: Boolean(row.top && legacy.pins_verified?.[channel]), read: false, matched: [], url });
          const html = cleanHtml(row.html ?? '', url || OA_BASE);
          const attachments = flatMap((row.attachments ?? []), a => {
            const valid = legacyAttachment(a, OA_BASE);
            return valid ? [valid] : [];
          });
          const old = details[row.id];
          if (html || row.text || attachments.length) {
            const keep = old && (old.oaVersion ?? 0) >= (row.dv ?? 0);
            const body = (keep ? old.html || html : html || old?.html) ?? '';
            const text = (keep ? old.text || row.text : row.text || old?.text) ?? '';
            details[row.id] = { html: body, text, images: imageLinks(body), oaVersion: keep ? old.oaVersion : row.dv,
              attachments: checkedOaAttachments(mergeAttachments(old?.attachments ?? [], attachments)) };
          }
        }
        return { ...cache, items: [...byId.values()].sort(noticeOrder), details, oaChannelById: channelIds, oaMembership: membership,
          pins_verified: { ...legacy.pins_verified, ...cache.pins_verified } };
      });
    },
  });
}
