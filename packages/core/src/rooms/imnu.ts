import type { Calendar, Room } from '../api.ts';
import { ParseError } from '../internal.ts';
import { stripHtml } from '../jwxt/imnu.ts';
import { IEDU_ORIGIN } from '../net/sites.ts';

export const IMNU_ROOM_ENDPOINTS = {
  entry: '/admin/xsd/pkgl/kjscx/kjscx',
  query: '/admin/xsd/pkgl/kjscx/getKxjscx?gridtype=jqgrid',
  periods: (xnxq: string, xqid = '') =>
    `/admin/xsd/pkgl/kjscx/getXnxqByJcxx?xnxq=${encodeURIComponent(xnxq)}&xqid=${encodeURIComponent(xqid)}`,
  weekDates: '/admin/xsd/pkgl/kjscx/getXqrqxx',
  calendar: (xnxq: string) =>
    `/admin/api/getZclistByXnxq?xnxq=${encodeURIComponent(xnxq)}&role=&userId=&xqid=2`,
  webUrl: `${IEDU_ORIGIN}/admin/xsd/pkgl/kjscx/kjscx`,
} as const;

export const IMNU_DEFAULT_PERIODS: readonly number[] = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

export const IMNU_CAMPUS_FALLBACK: ReadonlyArray<{ id: string; name: string }> = Object.freeze([
  { id: '1', name: '赛罕校区' },
  { id: '2', name: '盛乐校区' },
]);

/** 内师大超星教务 `ZD_JSLX` 教室类型字典（来源：kjscx 页面 select 与 formatterValue）。 */
export const IMNU_ROOM_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '02': '语音室',
  '03': '实验室',
  '05': '多媒体',
  '09': '网络教室',
  '10': '练功房',
  '14': '体育教室',
  '20': '智慧教室',
  '21': '多媒体授课室',
  '22': '语音教室',
  '23': '制图室',
  '24': '多媒体教室',
  '25': '生物实验室',
  '26': '其他',
  '27': '篮排馆',
  '28': '视听教室',
  '29': '画室',
  '30': '一般教室',
  '31': '直播教室',
  '32': '计算机房',
  '33': '微格教室',
  '34': '艺术类专用',
  '35': '羽毛球馆',
  '36': '舞蹈房',
  '37': '办公室',
  '38': '琴室',
});

/** 常规自习教室类型代码：多媒体教室 / 一般教室 / 多媒体授课室 / 智慧教室 / 多媒体。 */
export const REGULAR_ROOM_TYPE_CODES: ReadonlySet<string> = new Set(['24', '30', '21', '20', '05']);
export const REGULAR_ROOM_TYPE_NAMES: ReadonlySet<string> = new Set([
  '多媒体教室',
  '一般教室',
  '多媒体授课室',
  '智慧教室',
  '多媒体',
]);

/** 虚拟授课点与明显非自习的运动/餐饮/排练等场地名称特征。 */
export const NON_STUDY_BUILDING_RE = /线上|操场|球场|球馆|体育场馆|体育馆|武学馆|体操馆|射箭|排练厅|琴房|餐饮/;
export const SPECIAL_ROOM_NAME_RE = /实验|机房|计算机|语音|画室|琴房|琴室|舞蹈|练功|微格|制图|体育|篮排|羽毛球|乒乓球|射箭|体育场|操场|线上|餐饮|办公室|艺术类专用|视听|直播|专用/;

export function isSpecialImnuRoom(info: { typeCode?: string; type: string; name: string; building?: string }): boolean {
  if (info.building && NON_STUDY_BUILDING_RE.test(info.building)) return true;
  if (SPECIAL_ROOM_NAME_RE.test(info.name)) return true;
  const code = info.typeCode?.trim();
  if (code && Object.prototype.hasOwnProperty.call(IMNU_ROOM_TYPES, code)) {
    return !REGULAR_ROOM_TYPE_CODES.has(code);
  }
  const type = info.type.trim();
  if (type) return !REGULAR_ROOM_TYPE_NAMES.has(type);
  return false;
}

export function isNonStudyBuilding(name: string, rooms: readonly Room[]): boolean {
  if (NON_STUDY_BUILDING_RE.test(name)) return true;
  return rooms.length > 0 && rooms.every(room => room.special === true);
}

export interface ParsedImnuRoomEntry {
  term: string | null;
  campuses: { id: string; name: string }[];
  buildings: { id: string; name: string }[];
  types: { id: string; name: string }[];
  typeMap: Record<string, string>;
  availableWeeks: number[];
}

function parseSelectOptions(html: string, idOrName: string): { id: string; name: string }[] {
  const re = new RegExp(`<select[^>]*(?:id|name)=["']${idOrName}["'][^>]*>([\\s\\S]*?)<\\/select>`, 'i');
  const block = re.exec(html)?.[1];
  if (!block) return [];
  const out: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  const optRe = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
  let m: RegExpExecArray | null;
  while ((m = optRe.exec(block))) {
    const attrs = m[1] ?? '';
    const rawValue = /\bvalue=["']([^"']*)["']/i.exec(attrs)?.[1]?.trim() ?? '';
    const text = stripHtml(m[2]);
    if (!rawValue || !text || seen.has(rawValue)) continue;
    seen.add(rawValue);
    out.push({ id: rawValue, name: text });
  }
  return out;
}

export function parseImnuRoomEntryHtml(html: string): ParsedImnuRoomEntry {
  const term = /当前学年学期[\s\S]{0,120}?(\d{4}-\d{4}-\d+)/.exec(html)?.[1]
    ?? /\bxnxq\s*[:=]\s*["'](\d{4}-\d{4}-\d+)["']/.exec(html)?.[1]
    ?? null;

  const campuses = parseSelectOptions(html, 'xqdm');
  const buildings = parseSelectOptions(html, 'jxldm');
  const types = parseSelectOptions(html, 'jslx');

  const typeMap: Record<string, string> = { ...IMNU_ROOM_TYPES };
  for (const t of types) typeMap[t.id] = t.name;

  const fmtMatch = /formatterValue\s*[:=]\s*[`'"]([^`'"]+)[`'"]/.exec(html)?.[1];
  if (fmtMatch) {
    for (const pair of fmtMatch.split(';')) {
      const idx = pair.indexOf(':');
      if (idx <= 0) continue;
      const code = pair.slice(0, idx).trim();
      const label = pair.slice(idx + 1).trim();
      if (code && label) typeMap[code] = label;
    }
  }

  const weeksBlock = /<div[^>]*id=["']kxzc["'][^>]*>([\s\S]*?)<\/div>/i.exec(html)?.[1] ?? '';
  const weekSet = new Set<number>();
  const btnRe = /<button\b[^>]*>([\s\S]*?)<\/button>/gi;
  let bm: RegExpExecArray | null;
  while ((bm = btnRe.exec(weeksBlock))) {
    const n = Number(stripHtml(bm[1]));
    if (Number.isInteger(n) && n >= 1 && n <= 40) weekSet.add(n);
  }

  return {
    term,
    campuses: campuses.length ? campuses : IMNU_CAMPUS_FALLBACK.map(c => ({ ...c })),
    buildings,
    types,
    typeMap,
    availableWeeks: [...weekSet].sort((a, b) => a - b),
  };
}

export function parseImnuRoomPeriods(payload: unknown): number[] {
  if (!Array.isArray(payload)) return [...IMNU_DEFAULT_PERIODS];
  const set = new Set<number>();
  for (const item of payload) {
    if (!item || typeof item !== 'object') continue;
    const jc = Number((item as { jc?: unknown }).jc);
    if (Number.isInteger(jc) && jc >= 1 && jc <= 20) set.add(jc);
  }
  const sorted = [...set].sort((a, b) => a - b);
  return sorted.length ? sorted : [...IMNU_DEFAULT_PERIODS];
}

function intOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export function parseImnuRoomRow(
  raw: unknown,
  typeMap: Readonly<Record<string, string>>,
  fallbackCampusId: string,
): Room | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const name = stripHtml(row.jsmc ?? row.jsbh);
  if (!name) return null;
  const building = stripHtml(row.jxlmc ?? row.jxldm);
  const buildingId = stripHtml(row.jxldm) || undefined;
  const campusId = stripHtml(row.xqdm) || fallbackCampusId;
  const id = stripHtml(row.id ?? row.jsbh) || JSON.stringify([campusId, buildingId ?? building, name]);
  const typeCode = stripHtml(row.jslx);
  const type = (typeCode && typeMap[typeCode]) || typeCode;
  const rawFloor = stripHtml(row.szlc);
  const floor = rawFloor && !/^0+(?:层|楼)?$/.test(rawFloor)
    ? (/^\d+$/.test(rawFloor) ? `${rawFloor}层` : rawFloor)
    : undefined;
  const zone = stripHtml(row.gnqmc) || undefined;
  const seats = intOrNull(row.zdskrnrs);
  const examSeats = intOrNull(row.ksrnrs);
  const special = isSpecialImnuRoom({ typeCode, type, name, building });
  return {
    id,
    name,
    building,
    ...(buildingId ? { buildingId } : {}),
    campusId,
    seats,
    ...(examSeats !== null ? { examSeats } : {}),
    type,
    ...(floor ? { floor } : {}),
    ...(zone ? { zone } : {}),
    special,
  };
}

export interface ImnuRoomPage {
  page: number;
  total: number | null;
  totalPages: number | null;
  rows: Record<string, unknown>[];
  invalid: number;
}

export function parseImnuRoomPage(payload: unknown): ImnuRoomPage {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ParseError('rooms.query', '教务未返回可读取的教室列表');
  }
  const obj = payload as Record<string, unknown>;
  if (obj.ret !== undefined && obj.ret !== 0 && obj.ret !== '0') {
    const msg = stripHtml(obj.msg);
    throw new ParseError('rooms.query', msg || '教务空教室查询返回失败');
  }
  const rawList = Array.isArray(obj.results) ? obj.results : Array.isArray(obj.rows) ? obj.rows : null;
  if (!rawList) {
    throw new ParseError('rooms.query', '教室列表结构异常，无法确认查询结果');
  }
  const rows: Record<string, unknown>[] = [];
  let invalid = 0;
  for (const item of rawList) {
    if (item && typeof item === 'object' && !Array.isArray(item)) rows.push(item as Record<string, unknown>);
    else invalid++;
  }
  const total = intOrNull(obj.total);
  const totalPages = intOrNull(obj.totalPages);
  const page = intOrNull(obj.page) ?? 1;
  return {
    page,
    total: total !== null && total >= 0 ? total : null,
    totalPages: totalPages !== null && totalPages >= 0 ? totalPages : null,
    rows,
    invalid,
  };
}

export function validImnuDate(value: string): boolean {
  const ms = Date.parse(value);
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function dateToImnuWeekDay(
  date: string,
  calendar: Pick<Calendar, 'termStart' | 'weeks'> | null,
): { week: number; weekday: number } {
  if (!validImnuDate(date)) throw new ParseError('rooms.query', '请选择有效日期');
  if (!calendar?.termStart || !validImnuDate(calendar.termStart)) {
    throw new ParseError('rooms.query', '尚未获取到本学期校历，请先同步课表或切换为「按周次 · 星期」模式查询。');
  }
  const DAY_MS = 86_400_000;
  const diffDays = Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(calendar.termStart + 'T00:00:00Z')) / DAY_MS);
  const week = Math.floor(diffDays / 7) + 1;
  const weekday = ((diffDays % 7) + 7) % 7 + 1;
  const maxWeeks = calendar.weeks > 0 ? calendar.weeks : 20;
  if (week < 1 || week > maxWeeks) {
    throw new ParseError(
      'rooms.date',
      `该日期不在当前学期第 1–${maxWeeks} 周范围内；请改选学期内日期，或切换到「按周次 · 星期」模式查询。`,
    );
  }
  return { week, weekday };
}

export interface ImnuRoomFormInput {
  campusId: string;
  buildingIds?: readonly string[];
  weeks?: readonly number[];
  weekdays?: readonly number[];
  periods?: readonly number[];
  minSeats?: number;
  maxSeats?: number;
  roomTypeCode?: string;
  keyword?: string;
  pageSize?: number;
  pageNumber?: number;
}

export function buildImnuRoomForm(input: ImnuRoomFormInput): Record<string, string | number> {
  return {
    queryFields: 'id,jsbh,jsmc,jslx,zdskrnrs,jxlmc,szlc,gnqmc,xqmc,',
    _search: 'false',
    'page.size': input.pageSize ?? 500,
    'page.pn': input.pageNumber ?? 1,
    sort: 'id',
    order: 'asc',
    xqdm: input.campusId,
    jxldm: input.buildingIds?.length ? [...new Set(input.buildingIds)].join(',') : '',
    jsmc: input.keyword?.trim() ?? '',
    jsrlMin: input.minSeats && input.minSeats > 0 ? String(input.minSeats) : '',
    jsrlMax: input.maxSeats && input.maxSeats > 0 ? String(input.maxSeats) : '',
    jslx: input.roomTypeCode ?? '',
    type: '1',
    zcStr: input.weeks?.length ? [...new Set(input.weeks)].sort((a, b) => a - b).join(',') : '',
    xqStr: input.weekdays?.length ? [...new Set(input.weekdays)].sort((a, b) => a - b).join(',') : '',
    jcStr: input.periods?.length ? [...new Set(input.periods)].sort((a, b) => a - b).join(',') : '',
    begintime: '',
    endtime: '',
  };
}
