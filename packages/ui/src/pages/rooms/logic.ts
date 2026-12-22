// 空教室页纯逻辑：1–10 节次动态适配、日期↔周次换算、周次/星期文案、楼宇过滤与收藏置顶、结果内即时筛选、全天视图行筛选与焦点置顶。
import type { Calendar, Period, Room, RoomDay, RoomMeta } from '../../types.ts';
import { addDays } from '../../app/time.ts';

export const DEFAULT_PERIODS: readonly number[] = Object.freeze(Array.from({ length: 10 }, (_, i) => i + 1));
export const ALL_PERIODS: readonly number[] = DEFAULT_PERIODS;
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
export const WEEKDAYS: readonly { n: number; label: string }[] = [
  { n: 1, label: '周一' },
  { n: 2, label: '周二' },
  { n: 3, label: '周三' },
  { n: 4, label: '周四' },
  { n: 5, label: '周五' },
  { n: 6, label: '周六' },
  { n: 7, label: '周日' },
];

export function periodsOf(statePeriods: readonly Period[], metaPeriods?: readonly number[]): number[] {
  if (metaPeriods?.length) return [...new Set(metaPeriods)].filter(n => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  const fromState = [...new Set(statePeriods.map(p => p.n))].filter(n => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  return fromState.length ? fromState : [...DEFAULT_PERIODS];
}

/** 选中的节次（任意顺序、可重复）→ 升序连续区间：[1,2,5] → [[1,2],[5,5]]。越界值丢弃。 */
export function runs(periods: readonly number[], maxPeriod = 14): [number, number][] {
  const xs = [...new Set(periods)].filter(p => Number.isInteger(p) && p >= 1 && p <= maxPeriod).sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const p of xs) {
    const last = out[out.length - 1];
    if (last && p === last[1] + 1) last[1] = p; else out.push([p, p]);
  }
  return out;
}

/** "第 1–2、5 节"；空 → ""。 */
export function periodsText(periods: readonly number[], maxPeriod = 14): string {
  const r = runs(periods, maxPeriod);
  return r.length ? '第 ' + r.map(([a, b]) => (a === b ? String(a) : `${a}–${b}`)).join('、') + ' 节' : '';
}

/** "第 17 周" / "第 17–18 周" / "第 17、19 周"。 */
export function weeksText(weeks: readonly number[]): string {
  const r = runs(weeks, 40);
  return r.length ? '第 ' + r.map(([a, b]) => (a === b ? String(a) : `${a}–${b}`)).join('、') + ' 周' : '';
}

/** "周一、周三"。 */
export function weekdaysText(weekdays: readonly number[]): string {
  const xs = [...new Set(weekdays)].filter(d => Number.isInteger(d) && d >= 1 && d <= 7).sort((a, b) => a - b);
  if (xs.length === 7) return '周一至周日';
  return xs.map(d => WEEKDAYS[d - 1]?.label ?? `周${d}`).join('、');
}

/** 多个区间分别查询后取交集（保持兼容）。 */
export function intersect(lists: readonly Room[][]): Room[] {
  if (!lists.length) return [];
  const rest = lists.slice(1).map(l => new Set(l.map(r => r.id)));
  return lists[0]!.filter(r => rest.every(s => s.has(r.id)));
}

export interface DateWeekInfo {
  week: number | null;
  weekday: number;
  inTerm: boolean;
  maxWeeks: number;
  termStart: string | null;
  termEnd: string | null;
}

export function dateWeekInfo(
  date: string,
  calendar: Pick<Calendar, 'termStart' | 'weeks'> | null | undefined,
  fallbackWeeks = 20,
): DateWeekInfo {
  const maxWeeks = (calendar?.weeks && calendar.weeks > 0 ? calendar.weeks : fallbackWeeks) || 20;
  const d = new Date(date + 'T00:00:00Z');
  const dow = Number.isNaN(d.getTime()) ? 1 : d.getUTCDay();
  const weekday = dow === 0 ? 7 : dow;
  const termStart = calendar?.termStart && /^\d{4}-\d\d-\d\d$/.test(calendar.termStart) ? calendar.termStart : null;
  if (!termStart || Number.isNaN(d.getTime())) {
    return { week: null, weekday, inTerm: false, maxWeeks, termStart, termEnd: null };
  }
  const diffDays = Math.round((d.getTime() - Date.parse(termStart + 'T00:00:00Z')) / 86_400_000);
  const week = Math.floor(diffDays / 7) + 1;
  const termEnd = addDays(termStart, maxWeeks * 7 - 1);
  return {
    week,
    weekday,
    inTerm: week >= 1 && week <= maxWeeks,
    maxWeeks,
    termStart,
    termEnd,
  };
}

const natural = new Intl.Collator('zh-CN', { numeric: true });
export type RoomSort = 'building' | 'seats';

/** 按楼分组：收藏楼宇在前，其余按楼名；楼内按教室名自然排序（seats：座位多的在前）。 */
export function groupRooms(
  rooms: readonly Room[],
  favNames: ReadonlySet<string>,
  sort: RoomSort = 'building',
): { building: string; buildingId?: string; fav: boolean; rooms: Room[] }[] {
  const m = new Map<string, { buildingId?: string; rooms: Room[] }>();
  for (const r of rooms) {
    const bucket = m.get(r.building) ?? { buildingId: r.buildingId, rooms: [] };
    if (!bucket.buildingId && r.buildingId) bucket.buildingId = r.buildingId;
    bucket.rooms.push(r);
    m.set(r.building, bucket);
  }
  const byRoom = sort === 'seats'
    ? (a: Room, b: Room) => (b.seats ?? -1) - (a.seats ?? -1) || natural.compare(a.name, b.name)
    : (a: Room, b: Room) => natural.compare(a.name, b.name);
  return [...m].map(([building, b]) => ({
    building,
    buildingId: b.buildingId,
    fav: favNames.has(building),
    rooms: b.rooms.sort(byRoom),
  })).sort((a, b) => Number(b.fav) - Number(a.fav) || natural.compare(a.building, b.building));
}

/** 结果区即时筛选：关键词（教室名/楼宇名/楼层）+ 教室类型。 */
export function filterRooms(rooms: readonly Room[], filter: { keyword?: string; roomType?: string }): Room[] {
  const kw = filter.keyword?.trim().toLowerCase() ?? '';
  const type = filter.roomType?.trim() ?? '';
  if (!kw && !type) return [...rooms];
  return rooms.filter(r => {
    if (type && r.type !== type) return false;
    if (kw) {
      const hay = `${r.name} ${r.building} ${r.floor ?? ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
}

export function roomTypesIn(rooms: readonly Room[]): string[] {
  return [...new Set(rooms.map(r => r.type).filter(Boolean))].sort((a, b) => natural.compare(a, b));
}

/** 收藏开关：已有则移除，否则追加到末尾（去重，不设数量上限）。 */
export function toggleFav(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter(x => x !== id) : [...new Set([...list, id])];
}

/** 校区内的楼宇：可选过滤非自习/专用场地，收藏的在前（按收藏顺序），其余按名称。 */
export function buildingsOf(
  meta: RoomMeta,
  campusId: string,
  favs: readonly string[],
  excludeSpecial = false,
): RoomMeta['buildings'] {
  const bs = meta.buildings.filter(b => b.campusId === campusId && (!excludeSpecial || !b.special));
  const fi = (id: string) => { const i = favs.indexOf(id); return i < 0 ? Infinity : i; };
  return bs.sort((a, b) => fi(a.id) - fi(b.id) || natural.compare(a.name, b.name));
}

/** 日期文案：今天 / 明天 / 后天 / 12月22日，附星期与可选教学周。 */
export function dateText(date: string, today: string, week?: number | null): string {
  const d = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return date;
  const wk = '周' + WEEK[d.getUTCDay()];
  const rel = date === today ? '今天' : date === addDays(today, 1) ? '明天' : date === addDays(today, 2) ? '后天' : `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
  return week && week >= 1 ? `${rel} ${wk} · 第 ${week} 周` : `${rel} ${wk}`;
}

/** 节次预设：按当前作息与总节次（默认 1–10 节）划分为上午 / 下午 / 晚上 / 全天。 */
export function presets(
  periods: readonly Period[],
  allPeriods: readonly number[] = DEFAULT_PERIODS,
): { id: string; label: string; periods: number[] }[] {
  const allowed = new Set(allPeriods);
  const max = allPeriods[allPeriods.length - 1] ?? 10;
  const known = periods.filter(p => allowed.has(p.n) && /^\d\d:\d\d$/.test(p.start));
  const bucket = (f: (p: Period) => boolean, fb: number[]) => {
    const xs = known.filter(f).map(p => p.n);
    return xs.length ? xs : fb.filter(n => allowed.has(n));
  };
  const am = bucket(p => p.start < '12:00', [1, 2, 3, 4]);
  const pm = bucket(p => p.start >= '12:00' && p.start < '18:00', [5, 6, 7, 8]);
  const knownMax = known.length ? Math.max(...known.map(p => p.n)) : 0;
  const evKnown = known.filter(p => p.start >= '18:00').map(p => p.n);
  const evTail = known.length ? allPeriods.filter(n => n > knownMax) : [];
  const ev = known.length ? [...evKnown, ...evTail] : allPeriods.filter(n => n >= 9 && n <= max);
  return [
    { id: 'am', label: '上午', periods: am },
    { id: 'pm', label: '下午', periods: pm },
    { id: 'ev', label: '晚上', periods: ev.length ? ev : allPeriods.filter(n => n >= 9) },
    { id: 'all', label: '全天', periods: [...allPeriods] },
  ];
}

/** 默认节次：查今天时取"下一节尚未结束的那一节"起两节；已过最后一节或没有作息表 → 第 1–2 节。 */
export function defaultPeriods(
  periods: readonly Period[],
  nowMin: number,
  isToday: boolean,
  allPeriods: readonly number[] = DEFAULT_PERIODS,
): number[] {
  const fallback = allPeriods.length >= 2 ? [allPeriods[0]!, allPeriods[1]!] : allPeriods.length ? [allPeriods[0]!] : [1, 2];
  if (!isToday) return fallback;
  const allowed = new Set(allPeriods);
  const max = allPeriods[allPeriods.length - 1] ?? 10;
  const toMin = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
  const next = periods
    .filter(p => allowed.has(p.n) && /^\d\d:\d\d$/.test(p.end))
    .sort((a, b) => a.n - b.n)
    .find(p => toMin(p.end) > nowMin);
  if (!next) return fallback;
  return next.n >= max ? [max] : allowed.has(next.n + 1) ? [next.n, next.n + 1] : [next.n];
}

/** 空闲区间文案：busy=[3,4] → "第 1–2、5–10 节空闲"；全空 → "全天空闲"。 */
export function freeText(busy: readonly number[], allPeriods: readonly number[] = DEFAULT_PERIODS): string {
  const b = new Set(busy);
  const free = allPeriods.filter(p => !b.has(p));
  const max = allPeriods[allPeriods.length - 1] ?? 10;
  if (!free.length) return '全天占用';
  if (free.length === allPeriods.length) return '全天空闲';
  return periodsText(free, max) + '空闲';
}

export interface DayRow {
  id: string;
  name: string;
  type: string;
  floor?: string;
  seats: number | null;
  special: boolean;
  busy: Set<number>;
  freeCount: number;
}

export interface DayRowFilter {
  excludeSpecial?: boolean;
  onlyFree?: boolean;
  keyword?: string;
  allPeriods?: readonly number[];
}

/** 全天视图的行：优先使用 RoomDay.room 元数据，支持筛选并把 focus 教室置顶。 */
export function dayRows(
  day: readonly RoomDay[],
  names: ReadonlyMap<string, Room>,
  focus?: string,
  opts: DayRowFilter = {},
): DayRow[] {
  const allPeriods = opts.allPeriods?.length ? opts.allPeriods : DEFAULT_PERIODS;
  const kw = opts.keyword?.trim().toLowerCase() ?? '';
  const rows: DayRow[] = [];
  for (const d of day) {
    const info = d.room ?? names.get(d.roomId);
    const name = info?.name ?? d.roomId;
    const type = info?.type ?? '';
    const floor = info?.floor;
    const seats = info?.seats ?? null;
    const special = info?.special === true;
    const busy = new Set(d.busy);
    const freeCount = allPeriods.filter(p => !busy.has(p)).length;
    if (opts.excludeSpecial && special) continue;
    if (opts.onlyFree && freeCount === 0) continue;
    if (kw && !`${name} ${type} ${floor ?? ''}`.toLowerCase().includes(kw)) continue;
    rows.push({ id: d.roomId, name, type, floor, seats, special, busy, freeCount });
  }
  return rows.sort((a, b) => Number(b.id === focus) - Number(a.id === focus) || natural.compare(a.name, b.name));
}
