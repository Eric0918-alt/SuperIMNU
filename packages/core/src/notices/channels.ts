import type { NoticeChannel, NoticeChannelInfo, NoticeItem, NoticeQuery, NoticeSource, SuperJLU } from '../api.ts';
import { ParseError } from '../internal.ts';
import { collegeEntries } from './catalog.ts';

export const schoolChannel = '179577';
export const noticeSource = (id: NoticeChannel): NoticeSource => (id.startsWith('oa:') ? 'oa' : id) as NoticeSource;
export const canonicalChannel = (id: NoticeChannel): NoticeChannel => id === 'oa:' + schoolChannel ? 'oa' : id;
export const oaChannel = (id: NoticeChannel) => id === 'oa' ? schoolChannel : id.slice(3);

export const noticeChannels = (): NoticeChannelInfo[] =>
  collegeEntries.map(entry => ({
    id: `college:${entry.key}` as const,
    name: entry.name,
    group: entry.group,
    siteId: entry.siteId,
    siteName: entry.siteName,
    siteCategory: entry.siteCategory,
    columnName: entry.columnName,
  }));

export const noticeCatalog = (_names?: Record<string, string>): { id: NoticeChannel; name: string; group: string }[] =>
  noticeChannels();

const validChannelSet = new Set<NoticeSource>(collegeEntries.map(entry => `college:${entry.key}` as const));

/** 过滤掉失效/已停用的旧频道（如原吉大 oa）；允许为空数组（未选择官网时停在筛选界面）。 */
export function normalizeNoticeChannels(channels: readonly NoticeSource[] | undefined): NoticeSource[] {
  return [...new Set((channels ?? []).filter(id => validChannelSet.has(id)))];
}

export function resolveNoticeChannel(app: SuperJLU, selection: string, collegeOnly = false): NoticeChannel {
  const channels = (app.notices.catalog?.() ?? app.notices.channels()).filter(c => !collegeOnly || c.id.startsWith('college:'));
  if (!selection && channels.length) return channels[0]!.id;
  const exact = channels.find(c => c.id === selection || c.id === 'college:' + selection || c.name === selection);
  const matches = exact ? [exact] : channels.filter(c => c.name.includes(selection));
  if (!selection || matches.length !== 1) throw new ParseError('notice.channel', '未找到唯一栏目，请先查看栏目列表。');
  return matches[0]!.id;
}

export const noticeMatchesText = (item: NoticeItem, query: string) => !query || item.title.includes(query) || item.dept.includes(query);

export async function queryNotices(app: SuperJLU, query: NoticeQuery) {
  if (app.notices.list) return app.notices.list(query);
  if (query.refresh || query.more) await app.notices.refresh({ more: query.more });
  return app.notices.search(query.keyword ?? '').filter(item => item.source === noticeSource(query.channel));
}

export function splitSubscriptionTerms(value: string) {
  return [...new Set(value.split(/[,，]/).map(part => part.trim()).filter(Boolean))];
}
