// 内蒙古师范大学学院与机关官网通知栏目目录（首批收录计算机科学技术学院全部可抓取栏目）。
import type { NoticeSource } from '../api.ts';

export type CollegeParser = 'boda' | 'content' | 'divli' | 'eyou' | 'link';

/** 站点文章编号的分段步长（如 cs.imnu.edu.cn 早期为步长 1，2025 年 3 月迁移后为步长 10、尾号 4）。 */
export interface StrideSegment {
  low: number;
  high?: number;
  step: number;
  residue: number;
}

export interface CollegeCatalogEntry {
  readonly key: string;
  readonly siteId: string;
  readonly siteName: string;
  readonly siteCategory: '学院' | '机关';
  readonly columnName: string;
  readonly name: string;
  readonly group: string;
  readonly url: string;
  readonly parser: CollegeParser;
  readonly columnId?: number;
  readonly strides?: readonly StrideSegment[];
}

export const CS_IMNU_STRIDES: readonly StrideSegment[] = [
  { low: 1001, high: 1920, step: 1, residue: 0 },
  { low: 2064, step: 10, residue: 4 },
];

export const collegeEntries: readonly CollegeCatalogEntry[] = [
  { key: 'cs-tzgg', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '通知公告', name: '计算机科学技术学院·通知公告', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/tzgg.htm', parser: 'boda', columnId: 1029, strides: CS_IMNU_STRIDES },
  { key: 'cs-xydt', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '学院动态', name: '计算机科学技术学院·学院动态', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/xydt.htm', parser: 'boda', columnId: 1011, strides: CS_IMNU_STRIDES },
  { key: 'cs-bksjy', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '本科生教育', name: '计算机科学技术学院·本科生教育', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/xspy/bksjy.htm', parser: 'boda', columnId: 1025, strides: CS_IMNU_STRIDES },
  { key: 'cs-yjsjy', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '研究生教育', name: '计算机科学技术学院·研究生教育', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/xspy/yjsjy.htm', parser: 'boda', columnId: 1026, strides: CS_IMNU_STRIDES },
  { key: 'cs-jxjy', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '继续教育', name: '计算机科学技术学院·继续教育', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/xspy/jxjy.htm', parser: 'boda', columnId: 1044, strides: CS_IMNU_STRIDES },
  { key: 'cs-kxyj', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '科学研究', name: '计算机科学技术学院·科学研究', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/kxyj.htm', parser: 'boda', columnId: 1053, strides: CS_IMNU_STRIDES },
  { key: 'cs-dtjs', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '党团建设', name: '计算机科学技术学院·党团建设', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/dtjs.htm', parser: 'boda', columnId: 1028, strides: CS_IMNU_STRIDES },
  { key: 'cs-ggzy', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '公共资源', name: '计算机科学技术学院·公共资源', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/ggzy.htm', parser: 'boda', columnId: 1030, strides: CS_IMNU_STRIDES },
  { key: 'cs-szml', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '师资名录', name: '计算机科学技术学院·师资名录', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/szdw/szml.htm', parser: 'boda', columnId: 1019, strides: CS_IMNU_STRIDES },
  { key: 'cs-szdw', siteId: 'cs', siteName: '计算机科学技术学院', siteCategory: '学院', columnName: '师资队伍', name: '计算机科学技术学院·师资队伍', group: '计算机科学技术学院', url: 'https://cs.imnu.edu.cn/szdw/szdw.htm', parser: 'boda', columnId: 1020, strides: CS_IMNU_STRIDES },
];

/** 兼容旧元组视图：[key, name, group, url, parser] */
export const collegeCatalog: readonly (readonly [string, string, string, string, CollegeParser])[] =
  collegeEntries.map(e => [e.key, e.name, e.group, e.url, e.parser] as const);

export const DEFAULT_NOTICE_CHANNELS: readonly NoticeSource[] = [];
