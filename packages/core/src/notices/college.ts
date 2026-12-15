import { matchAll } from '../compat.ts';
import { elements, hasClass, parseHtml, textContent } from '../html/index.ts';
import { upgradeSchoolUrl } from '../allowlist.ts';
import type { Element } from '../html/index.ts';
import { hashText } from '../timetable/index.ts';
import type { NoticeItem, NoticeSource } from '../api.ts';
import { ParseError } from '../internal.ts';
import { byClass, byId, extractArticle, httpUrl } from './article.ts';
import type { BodyMatcher, Article } from './article.ts';
import { collegeEntries } from './catalog.ts';
import type { CollegeParser, StrideSegment } from './catalog.ts';

export interface CollegeChannel {
  id: `college:${string}`;
  name: string;
  group: string;
  url: string;
  parser: CollegeParser;
  columnId?: number;
  strides?: readonly StrideSegment[];
}

export const collegeChannels = new Map<NoticeSource, CollegeChannel>(
  collegeEntries.map(entry => {
    const id = `college:${entry.key}` as const;
    return [id, { id, name: entry.name, group: entry.group, url: entry.url, parser: entry.parser,
      columnId: entry.columnId, strides: entry.strides }];
  }),
);

const skipTitles = new Set(['查看详情', '查看详情+', '更多', '更多+', '查看更多', '查看更多+', 'more']);
const bodaArticle = /info\/(\d+)\/(\d+)\.htm$/i;
const contentArticle = /content_(\d+)\.html$/i;
const divliArticle = /\/(\d+)\.html$/i;
const plain = (s: string) => s.replace(/\s+/g, ' ').trim();
const listItem = (el: Element) => el.tag === 'li';
const hospitalItem = (el: Element) => el.tag === 'div' && hasClass(el, 'li');

function eyouId(href: string): string | undefined {
  let view = false;
  for (const param of matchAll(href, /[?&]c=View(?=&)|&aid=(\d+)/gi)) {
    if (param[1] === undefined) view = true;
    else if (view) return param[1];
  }
}

function formatTime(h?: string, m?: string, s?: string): string {
  if (!h || !m) return '';
  return `T${h.padStart(2, '0')}:${m.padStart(2, '0')}:${(s ?? '00').padStart(2, '0')}`;
}

export function dateOf(s: string): string | null {
  const ymd = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日)?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (ymd) {
    const y = Number(ymd[1]), mo = Number(ymd[2]), d = Number(ymd[3]);
    if (y >= 1990 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}${formatTime(ymd[4], ymd[5], ymd[6])}`;
    }
  }
  const mdy = /(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (mdy) {
    const mo = Number(mdy[1]), d = Number(mdy[2]), y = Number(mdy[3]);
    if (y >= 1990 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}${formatTime(mdy[4], mdy[5], mdy[6])}`;
    }
  }
  return null;
}

const widgetDates = [
  /<strong>\s*(\d{1,2})\s*<\/strong>\s*(\d{4})[-/.](\d{1,2})/i,
  /<b>\s*(\d{1,2})\s*<\/b>\s*(?:<[^<>]+>\s*)?(?:\/\s*)?(\d{4})[-/.](\d{1,2})/i,
  /<p>\s*(\d{1,2})\s*<\/p>\s*<p>\s*(\d{4})[-/.](\d{1,2})/i,
];
function widgetDate(html: string): string | null {
  for (const pattern of widgetDates) {
    const m = pattern.exec(html);
    if (!m) continue;
    const d = Number(m[1]), y = Number(m[2]), month = Number(m[3]);
    if (d >= 1 && d <= 31 && y >= 1990 && y <= 2100 && month >= 1 && month <= 12) {
      return `${y}-${m[3]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
    }
  }
  return null;
}

function find(el: Element, predicate: (child: Element) => boolean, skip?: (child: Element) => boolean): Element | undefined {
  for (const child of elements(el, skip)) if (predicate(child)) return child;
  return undefined;
}

function innerTitle(el: Element): string {
  const label = find(el, e => /^(span|p|div|h3)$/.test(e.tag) && (hasClass(e, 'tit') || hasClass(e, 'title')));
  const heading = find(el, e => e.tag === 'h3');
  const first = el.children.find(x => typeof x !== 'string' || x.trim());
  const index = typeof first === 'object' && first.tag === 'strong' && /^\d{1,3}$/.test(textContent(first).trim()) ? first : null;
  return (label && plain(textContent(label))) || (heading && plain(textContent(heading)))
    || plain(textContent(el, child => child === index));
}

function divliId(url: URL): string {
  const numeric = divliArticle.exec(url.pathname)?.[1];
  if (numeric) return numeric;
  url.hash = '';
  const href = url.href;
  return href.length <= 900 ? href : '~' + hashText(href) + '-' + hashText([...href].reverse().join(''));
}

/** Older hospital lists used a row number when a URL had no site-issued number. */
export function restoreCollegeIdentity(item: NoticeItem): NoticeItem {
  const channel = collegeChannels.get(item.source);
  if (channel?.parser !== 'divli') return item;
  const raw = httpUrl(item.url, channel.url);
  if (!raw || raw.hostname !== new URL(channel.url).hostname) return item;
  const url = upgradeSchoolUrl(raw);
  return { ...item, id: `${item.source.slice(8)}:${divliId(url)}`, url: url.href };
}

export function extractBodaNumericId(item: Pick<NoticeItem, 'id' | 'url'>): { columnId: number; articleId: number } | null {
  const m = bodaArticle.exec(item.url) ?? /(\d+)-(\d+)$/.exec(item.id);
  if (!m) return null;
  const columnId = Number(m[1]), articleId = Number(m[2]);
  return Number.isSafeInteger(columnId) && Number.isSafeInteger(articleId) ? { columnId, articleId } : null;
}

export function parseCollegeList(html: string, source: NoticeSource, pageUrl?: string): NoticeItem[] {
  const channel = collegeChannels.get(source);
  if (!channel) throw new ParseError('college', '未知学院栏目');
  if (channel.parser === 'link') return [];
  const resolveUrl = pageUrl ?? channel.url;
  const base = new URL(channel.url);
  const { elements: list } = parseHtml(html);
  const items: NoticeItem[] = [];
  const seen = new Set<string>();
  const articlePrefix = base.pathname.replace(/\/$/, '') + '/';
  function add(href: string | undefined, id: string | undefined, title: string, publishedAt: string | null) {
    const raw = httpUrl(href, resolveUrl);
    if (!raw || raw.hostname !== base.hostname || !title) return;
    const url = upgradeSchoolUrl(raw);
    if (channel!.parser === 'divli') id = divliId(url);
    if (!id || seen.has(id)) return;
    if (channel!.parser === 'content' && !url.pathname.startsWith(articlePrefix)) return;
    seen.add(id);
    items.push({ id: `${source.slice(8)}:${id}`, source, title, publishedAt, url: url.href, dept: channel!.name,
      read: false, pinned: false, matched: [], listed: true, origin: 'list' });
  }
  for (let i = 0; i < list.length; i++) {
    const el = list[i]!;
    if (channel.parser === 'boda') {
      let a: Element | undefined;
      if (el.tag === 'li') {
        a = find(el, c => c.tag === 'a' && bodaArticle.test(c.attrs.href ?? ''), listItem);
      } else if (el.tag === 'div') {
        // 博达站群（如 cs.imnu.edu.cn）常见结构：<div><div class="dateR gray">MM/DD/YYYY HH:MM:SS</div><a href="info/..." class="nLink">标题</a></div>
        a = el.children.find((c): c is Element => typeof c === 'object' && c.tag === 'a' && bodaArticle.test(c.attrs.href ?? ''));
      }
      if (!a) continue;
      const match = bodaArticle.exec(a.attrs.href ?? '')!;
      const title = a.attrs.title?.trim() || innerTitle(a);
      const id = match[1] + '-' + match[2];
      if (!title || skipTitles.has(title) || seen.has(id)) continue;
      const date = dateOf(textContent(el, c => c.tag === 'a' || (el.tag === 'li' && listItem(c))))
        ?? widgetDate(html.slice(a.innerStart, a.innerEnd))
        ?? dateOf(plain(textContent(el, el.tag === 'li' ? listItem : undefined)));
      add(a.attrs.href, id, title, date);
    } else if (channel.parser === 'divli') {
      if (!hospitalItem(el)) continue;
      const a = find(el, c => c.tag === 'a', hospitalItem);
      if (!a) continue;
      const p = find(a, c => hasClass(c, 'p'));
      const date = find(a, c => hasClass(c, 'y'));
      if (p) add(a.attrs.href, undefined, plain(textContent(p)), date ? dateOf(plain(textContent(date))) : null);
    } else {
      if (el.tag !== 'a') continue;
      const { href } = el.attrs;
      const eyou = channel.parser === 'eyou';
      const id = eyou ? eyouId(href ?? '') : contentArticle.exec(href ?? '')?.[1];
      if (!id) continue;
      const title = eyou ? plain(textContent(el)) : innerTitle(el);
      if (title.length < 4 || skipTitles.has(title)) continue;
      let next = i + 1;
      while (list[next] && list[next]!.start < el.end) next++;
      const span = list[next];
      const spanDate = span?.tag === 'span' && !html.slice(el.end, span.start).trim() ? dateOf(plain(textContent(span))) : null;
      const date = spanDate ?? (eyou ? null : widgetDate(html.slice(el.innerStart, el.innerEnd)) ?? dateOf(title));
      add(href, id, title, date);
      if (eyou && items.length >= 30) break;
    }
  }
  return items;
}

export interface BodaPager {
  totalItems: number | null;
  pageUrls: string[];
}

/** 解析博达列表首页的分页信息（如共298条、xydt/19.htm … xydt/1.htm），返回除第 1 页外按顺序排列的剩余页 URL。 */
export function parseBodaPager(html: string, pageUrl: string, maxPages = 80): BodaPager {
  const totalMatch = /共\s*(\d+)\s*条/.exec(html);
  const totalItems = totalMatch ? Number(totalMatch[1]) : null;
  const base = new URL(pageUrl);
  const stemMatch = /\/([a-z0-9_-]+)\.htm$/i.exec(base.pathname);
  const stem = stemMatch?.[1]?.toLowerCase() ?? '';
  const { elements: list } = parseHtml(html);

  let prefix: string | null = null;
  let maxNum = 0;

  for (const el of list) {
    if (el.tag !== 'a') continue;
    const href = el.attrs.href?.trim();
    if (!href) continue;
    const resolved = httpUrl(href, pageUrl);
    if (!resolved || resolved.hostname !== base.hostname) continue;
    const m = /^(.*\/([a-z0-9_-]+)\/)(\d+)\.htm$/i.exec(resolved.pathname);
    if (!m) continue;
    const dirStem = m[2]!.toLowerCase();
    const num = Number(m[3]);
    if (!Number.isSafeInteger(num) || num < 1 || num > 5000) continue;
    // 跳过文章路径 info/1029/5404.htm，仅认与当前栏目同名的分页目录（或位于 .p_pages 内）
    if (dirStem === 'info' || (stem && dirStem !== stem)) continue;
    if (num > maxNum) {
      maxNum = num;
      prefix = upgradeSchoolUrl(new URL(m[1]!, resolved.origin)).href;
    }
  }

  if (!prefix || maxNum < 1) return { totalItems, pageUrls: [] };
  const pageUrls: string[] = [];
  const limit = Math.min(maxNum, maxPages);
  for (let n = maxNum; n > maxNum - limit; n--) {
    pageUrls.push(`${prefix}${n}.htm`);
  }
  return { totalItems, pageUrls };
}

export interface BodaArticleMeta {
  title: string;
  publishedAt: string | null;
  article: Article;
}

const errorTitlePattern = /(?:404错误|页面不存在|网页不存在|系统提示|访问出错)/i;

/** 从博达文章详情页提取标题、发布时间与正文；空壳页/404 页返回 null。 */
export function parseBodaArticleMeta(html: string, url: string, siteTitleHint = ''): BodaArticleMeta | null {
  const doc = parseHtml(html);
  const titleEl = doc.elements.find(e => e.tag === 'title');
  const rawPageTitle = titleEl ? plain(textContent(titleEl)) : '';
  if (errorTitlePattern.test(rawPageTitle)) return null;

  let strippedTitle = rawPageTitle;
  const suffixIdx = rawPageTitle.lastIndexOf('-');
  const siteSuffix = suffixIdx > 0 ? rawPageTitle.slice(suffixIdx + 1).trim() : '';
  if (suffixIdx > 0 && siteSuffix.length >= 2 && siteSuffix.length <= 30) {
    strippedTitle = rawPageTitle.slice(0, suffixIdx).trim();
  }

  const headingEl = doc.elements.find(e =>
    (e.tag === 'h1' || e.tag === 'h2' || (e.tag === 'h3' && (hasClass(e, 'title') || hasClass(e, 'tit')))) &&
    plain(textContent(e)).length >= 2,
  );
  const headingTitle = headingEl ? plain(textContent(headingEl)) : '';
  const isSiteOnly = (t: string) => !t || t === siteSuffix || (siteTitleHint && t === siteTitleHint) || t === '计算机科学技术学院';

  const title = !isSiteOnly(headingTitle) ? headingTitle : (!isSiteOnly(strippedTitle) ? strippedTitle : '');
  const article = extractArticle(html, url, doc);

  const metaDateMatch =
    /(?:日期|发布时间|发布日期|时间)[：:]\s*([0-9]{4}[-/.年][0-9]{1,2}[-/.月][0-9]{1,2}(?:日)?(?:\s+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)?)/.exec(html)
    ?? /class="[^"]*\bdateR\b[^"]*"[^>]*>([^<]+)</i.exec(html);
  const publishedAt = metaDateMatch ? dateOf(metaDateMatch[1]!) : null;

  if (!title && !publishedAt && !article.text.trim()) return null;
  if (!title) return null;
  return { title, publishedAt, article };
}

/** 从站点首页或列表页提取全站出现过的最大文章编号，用于确定历史回溯上界。 */
export function extractSiteMaxArticleId(html: string): number | null {
  let max = 0;
  for (const m of matchAll(html, /info\/\d+\/(\d+)\.htm/gi)) {
    const id = Number(m[1]);
    if (Number.isSafeInteger(id) && id > max && id < 10_000_000) max = id;
  }
  return max > 0 ? max : null;
}

const hospitalBodies = new Map<string, BodyMatcher>([
  ['www.jdyy.cn', byId('articlecontent')],
  ['www.jdey.com.cn', byClass('contxt')],
  ['www.zrlyyy.com', el => el.tag === 'div' && el.attrs.class?.trim() === 'text'],
]);

export function parseCollegeDetail(html: string, url: string): Article {
  const host = new URL(url).hostname;
  if (host === 'www.zrlyyy.com') {
    const mark = html.indexOf('article_details1');
    if (mark >= 0) html = html.slice(mark);
  }
  const preferred = hospitalBodies.get(host);
  return extractArticle(html, url, undefined, preferred ? [preferred] : []);
}
