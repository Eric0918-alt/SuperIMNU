import type { Calendar, Room, RoomDay, RoomMeta, RoomQuery, SuperJLU } from '../api.ts';
import { NetworkError, ParseError } from '../internal.ts';
import type { Clock, Persist, SchoolClient } from '../internal.ts';
import { parseImnuCalendarAndPeriods } from '../jwxt/imnu.ts';
import { IEDU_ORIGIN } from '../net/sites.ts';
import { ROOM_META_KEY } from './meta-key.ts';
import { roomMatches } from './search.ts';
import {
  buildImnuRoomForm,
  dateToImnuWeekDay,
  IMNU_DEFAULT_PERIODS,
  IMNU_ROOM_ENDPOINTS,
  IMNU_ROOM_TYPES,
  isNonStudyBuilding,
  NON_STUDY_BUILDING_RE,
  parseImnuRoomEntryHtml,
  parseImnuRoomPage,
  parseImnuRoomPeriods,
  parseImnuRoomRow,
  validImnuDate,
} from './imnu.ts';

export { ROOM_META_KEY } from './meta-key.ts';
export const ROOM_PERIODS: readonly number[] = IMNU_DEFAULT_PERIODS;
export const ROOM_META_TTL_MS = 86_400_000;
const DAY_CACHE_TTL_MS = 300_000;
const PAGE_SIZE = 500;
const MAX_PAGES = 20;
const favoritesKey = 'room_favorites';

interface Context {
  client: SchoolClient;
  persist: Persist;
  clock: Clock;
  termId?: () => string | null;
  calendar?: () => Calendar | null;
}

interface CachedMeta {
  v: 3;
  at: number;
  route: SchoolClient['route'];
  term: string | null;
  termStart: string | null;
  weeks: number;
  typeMap: Record<string, string>;
  buildingRooms: Record<string, Room[]>;
  data: RoomMeta;
}

function validMeta(value: unknown): value is CachedMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const c = value as Partial<CachedMeta>;
  const data = c.data;
  if (c.v !== 3 || typeof c.at !== 'number' || !data || typeof data !== 'object') return false;
  if (!Array.isArray(data.campuses) || !Array.isArray(data.buildings) || !Array.isArray(data.types)) return false;
  if (!c.typeMap || typeof c.typeMap !== 'object' || !c.buildingRooms || typeof c.buildingRooms !== 'object') return false;
  const okName = (list: unknown[], building = false) =>
    list.every(item =>
      item && typeof item === 'object' &&
      typeof (item as { id?: unknown }).id === 'string' &&
      typeof (item as { name?: unknown }).name === 'string' &&
      (!building || typeof (item as { campusId?: unknown }).campusId === 'string'));
  return okName(data.campuses) && okName(data.buildings, true) && okName(data.types);
}

function inferCampusFromName(name: string, campuses: readonly { id: string; name: string }[]): string {
  for (const c of campuses) {
    const stem = c.name.replace(/(校区|校园)$/, '');
    if (stem && name.includes(stem)) return c.id;
  }
  return '';
}

function normalizePeriods(q: RoomQuery, allowed: readonly number[]): number[] {
  const raw = q.periodList?.length
    ? [...new Set(q.periodList)].sort((a, b) => a - b)
    : (() => {
      const [first, last] = q.periods;
      if (!Number.isInteger(first) || !Number.isInteger(last) || last < first) return [];
      const out: number[] = [];
      for (let n = first; n <= last; n++) out.push(n);
      return out;
    })();
  const maxPeriod = allowed[allowed.length - 1] ?? 10;
  if (!raw.length || raw.some(n => !allowed.includes(n))) {
    throw new ParseError('rooms.query', `节次应在 1–${maxPeriod} 且起始不得晚于结束`);
  }
  return raw;
}

function validateSeats(q: RoomQuery) {
  for (const [min, max] of [[q.minSeats, q.maxSeats], [q.minExamSeats, q.maxExamSeats]]) {
    if ([min, max].some(v => v !== undefined && (!Number.isSafeInteger(v) || v < 0)) || (min && max && min > max)) {
      throw new ParseError('rooms.query', '座位数应为从小到大的非负整数');
    }
  }
}

export function createRoomsModule(ctx: Context) {
  let cached: CachedMeta | null = null;
  let pending: Promise<CachedMeta> | undefined;
  let stored: Promise<CachedMeta | null> | undefined;
  const days = new Map<string, { until: number; value: Promise<RoomDay[]> }>();

  const ajaxHeaders = {
    Accept: 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest',
    Origin: IEDU_ORIGIN,
    Referer: IMNU_ROOM_ENDPOINTS.webUrl,
  };

  async function fetchJson<T>(method: 'GET' | 'POST', path: string, form?: Record<string, string | number>): Promise<T> {
    const res = await ctx.client.request(method, IEDU_ORIGIN + path, {
      headers: ajaxHeaders,
      ...(form ? { form } : {}),
      site: 'jwxt',
      idempotent: true,
    });
    if (res.status !== 200) throw new NetworkError('http', '教务空教室接口请求失败', res.status);
    try {
      return JSON.parse(res.text()) as T;
    } catch (error) {
      if (error instanceof SyntaxError) throw new ParseError('rooms', '教务空教室接口返回的内容不是 JSON，请稍后再试。');
      throw error;
    }
  }

  async function fetchAllPages(
    formInput: Parameters<typeof buildImnuRoomForm>[0],
    typeMap: Readonly<Record<string, string>>,
    campusId: string,
  ): Promise<Room[]> {
    const result = new Map<string, Room>();
    const seen = new Set<string>();
    let expectedTotal: number | null = null;
    let expectedPages: number | null = null;

    for (let pageNumber = 1; pageNumber <= MAX_PAGES; pageNumber++) {
      const form = buildImnuRoomForm({ ...formInput, pageSize: PAGE_SIZE, pageNumber });
      const raw = await fetchJson<unknown>('POST', IMNU_ROOM_ENDPOINTS.query, form);
      const page = parseImnuRoomPage(raw);
      if (page.invalid > 0) throw new ParseError('rooms.query', '教室记录格式异常，无法确认查询结果');
      if (expectedTotal === null && page.total !== null) expectedTotal = page.total;
      if (expectedPages === null && page.totalPages !== null && page.totalPages > 0) expectedPages = page.totalPages;

      const before = seen.size;
      for (const row of page.rows) {
        const room = parseImnuRoomRow(row, typeMap, campusId);
        if (!room) throw new ParseError('rooms.query', '教室记录格式异常，无法确认查询结果');
        seen.add(room.id);
        result.set(room.id, room);
      }

      if (expectedTotal === null && seen.size - before < page.rows.length) {
        throw new ParseError('rooms.query', '教室记录分页重复，无法确认查询结果');
      }
      if (expectedTotal !== null) {
        if (seen.size >= expectedTotal) break;
        if (seen.size === before || (expectedPages !== null && pageNumber >= expectedPages && seen.size < expectedTotal)) {
          throw new ParseError('rooms.query', '教室记录未获取完整，无法确认查询结果');
        }
      } else if (page.rows.length < PAGE_SIZE) {
        break;
      } else if (seen.size === before) {
        throw new ParseError('rooms.query', '教室记录未获取完整，无法确认查询结果');
      }
      if (pageNumber === MAX_PAGES && (expectedTotal === null || seen.size < expectedTotal)) {
        throw new ParseError('rooms.query', '教室记录未获取完整，无法确认查询结果');
      }
    }
    return [...result.values()];
  }

  async function loadMeta(): Promise<CachedMeta> {
    const { client, clock, persist } = ctx;
    const currentTerm = ctx.termId?.() ?? null;
    const old = cached ?? await (stored ?? persist.get<CachedMeta>(ROOM_META_KEY));
    if (
      validMeta(old) &&
      old.route === client.route &&
      clock.now().getTime() - old.at < ROOM_META_TTL_MS &&
      (!currentTerm || !old.term || old.term === currentTerm)
    ) {
      return old;
    }

    const htmlRes = await client.request('GET', IEDU_ORIGIN + IMNU_ROOM_ENDPOINTS.entry, {
      headers: { Accept: 'text/html,*/*;q=0.8', Referer: IEDU_ORIGIN + '/admin/' },
      site: 'jwxt',
      idempotent: true,
    });
    if (htmlRes.status !== 200) throw new NetworkError('http', '无法加载空教室查询页面', htmlRes.status);
    const entry = parseImnuRoomEntryHtml(htmlRes.text());
    const term = entry.term ?? currentTerm ?? '';

    const periodsTask = term
      ? fetchJson<unknown>('GET', IMNU_ROOM_ENDPOINTS.periods(term, '')).then(parseImnuRoomPeriods).catch(() => [...IMNU_DEFAULT_PERIODS])
      : Promise.resolve([...IMNU_DEFAULT_PERIODS]);

    const liveCal = ctx.calendar?.();
    const calTask: Promise<{ termStart: string | null; weeks: number }> =
      liveCal?.termStart
        ? Promise.resolve({ termStart: liveCal.termStart, weeks: liveCal.weeks || 20 })
        : term
          ? fetchJson<unknown>('GET', IMNU_ROOM_ENDPOINTS.calendar(term))
            .then(raw => {
              const parsed = parseImnuCalendarAndPeriods(raw, term);
              return { termStart: parsed.calendar.termStart, weeks: parsed.calendar.weeks || 20 };
            })
            .catch(() => ({ termStart: null, weeks: entry.availableWeeks[entry.availableWeeks.length - 1] ?? 20 }))
          : Promise.resolve({ termStart: null, weeks: entry.availableWeeks[entry.availableWeeks.length - 1] ?? 20 });

    const [periods, calInfo, campusCatalogs] = await Promise.all([
      periodsTask,
      calTask,
      Promise.all(entry.campuses.map(async campus => [
        campus.id,
        await fetchAllPages({ campusId: campus.id }, entry.typeMap, campus.id),
      ] as const)),
    ]);

    const buildingRooms: Record<string, Room[]> = {};
    const buildingsMap = new Map<string, { id: string; name: string; campusId: string; special?: boolean; roomCount?: number }>();

    for (const [campusId, rooms] of campusCatalogs) {
      const grouped = new Map<string, { name: string; rooms: Room[] }>();
      for (const room of rooms) {
        const bId = room.buildingId || room.building;
        if (!bId) continue;
        const bucket = grouped.get(bId) ?? { name: room.building || bId, rooms: [] };
        bucket.rooms.push(room);
        grouped.set(bId, bucket);
      }
      for (const [bId, bucket] of grouped) {
        const existing = buildingRooms[bId];
        if (!existing) {
          buildingRooms[bId] = bucket.rooms;
          buildingsMap.set(bId, {
            id: bId,
            name: bucket.name,
            campusId,
            special: isNonStudyBuilding(bucket.name, bucket.rooms),
            roomCount: bucket.rooms.length,
          });
        } else {
          // 理论上楼宇唯一属于单个校区；若遇到跨校区重用 ID，则保留更多教室所属校区
          if (bucket.rooms.length > existing.length) {
            buildingRooms[bId] = bucket.rooms;
            buildingsMap.set(bId, {
              id: bId,
              name: bucket.name,
              campusId,
              special: isNonStudyBuilding(bucket.name, bucket.rooms),
              roomCount: bucket.rooms.length,
            });
          }
        }
      }
    }

    for (const b of entry.buildings) {
      if (buildingsMap.has(b.id)) continue;
      const inferred = inferCampusFromName(b.name, entry.campuses);
      if (!inferred) continue;
      buildingsMap.set(b.id, {
        id: b.id,
        name: b.name,
        campusId: inferred,
        special: NON_STUDY_BUILDING_RE.test(b.name),
        roomCount: 0,
      });
    }

    const types = entry.types.length
      ? entry.types
      : Object.entries(IMNU_ROOM_TYPES).map(([id, name]) => ({ id, name }));

    const result: CachedMeta = {
      v: 3,
      at: clock.now().getTime(),
      route: client.route,
      term: term || null,
      termStart: calInfo.termStart,
      weeks: calInfo.weeks,
      typeMap: entry.typeMap,
      buildingRooms,
      data: {
        campuses: entry.campuses,
        buildings: [...buildingsMap.values()],
        types,
        periods,
        ...(term ? { term } : {}),
        weeks: calInfo.weeks,
        ...(entry.availableWeeks.length ? { availableWeeks: entry.availableWeeks } : {}),
      },
    };
    await persist.set(ROOM_META_KEY, result);
    return result;
  }

  function metadata() {
    const currentTerm = ctx.termId?.() ?? null;
    if (
      cached &&
      cached.route === ctx.client.route &&
      ctx.clock.now().getTime() - cached.at < ROOM_META_TTL_MS &&
      (!currentTerm || !cached.term || cached.term === currentTerm)
    ) {
      return Promise.resolve(cached);
    }
    if (pending) return pending;
    const task = loadMeta().then(value => {
      if (pending === task) cached = value;
      return value;
    }).finally(() => { if (pending === task) pending = undefined; });
    return pending = task;
  }

  function effectiveCalendar(info: CachedMeta): Pick<Calendar, 'termStart' | 'weeks'> | null {
    const live = ctx.calendar?.();
    if (live?.termStart) return { termStart: live.termStart, weeks: live.weeks || info.weeks || 20 };
    if (info.termStart) return { termStart: info.termStart, weeks: info.weeks || 20 };
    return null;
  }

  const module: SuperJLU['rooms'] = {
    async meta() { return (await metadata()).data; },
    async query(q) {
      if (!q.campusId) throw new ParseError('rooms.query', '请选择校区');
      validateSeats(q);
      const info = await metadata();
      const allowedPeriods = info.data.periods?.length ? info.data.periods : ROOM_PERIODS;
      const periods = normalizePeriods(q, allowedPeriods);
      const maxWeeks = effectiveCalendar(info)?.weeks ?? info.weeks ?? 20;

      let weeks: number[];
      let weekdays: number[];
      if (q.weeks?.length || q.weekdays?.length) {
        weeks = [...new Set(q.weeks ?? [])].filter(w => Number.isInteger(w) && w >= 1 && w <= Math.max(maxWeeks, 30)).sort((a, b) => a - b);
        weekdays = [...new Set(q.weekdays ?? [])].filter(d => Number.isInteger(d) && d >= 1 && d <= 7).sort((a, b) => a - b);
        if (!weeks.length) throw new ParseError('rooms.query', '请至少选择一个周次');
        if (!weekdays.length) throw new ParseError('rooms.query', '请至少选择一个星期');
      } else {
        if (!q.date) throw new ParseError('rooms.query', '请选择有效日期');
        const resolved = dateToImnuWeekDay(q.date, effectiveCalendar(info));
        weeks = [resolved.week];
        weekdays = [resolved.weekday];
      }

      const typeEntry = q.roomType
        ? info.data.types.find(t => t.id === q.roomType || t.name === q.roomType)
        : undefined;
      const buildingIds = q.buildingIds?.length ? [...new Set(q.buildingIds)] : [];

      const rawRooms = await fetchAllPages(
        {
          campusId: q.campusId,
          buildingIds,
          weeks,
          weekdays,
          periods,
          minSeats: q.minSeats,
          maxSeats: q.maxSeats,
          roomTypeCode: typeEntry?.id ?? (q.roomType && Object.prototype.hasOwnProperty.call(info.typeMap, q.roomType) ? q.roomType : undefined),
          keyword: q.keyword,
        },
        info.typeMap,
        q.campusId,
      );

      const buildingSet = buildingIds.length ? new Set(buildingIds) : null;
      const keyword = q.keyword?.trim().toLowerCase() ?? '';
      return rawRooms.filter(room => {
        if (room.campusId !== q.campusId) return false;
        if (buildingSet && (!room.buildingId || !buildingSet.has(room.buildingId))) return false;
        if (!roomMatches(room, q, typeEntry?.name ?? typeEntry?.id)) return false;
        if (q.excludeSpecial && room.special) return false;
        if (keyword && !room.name.toLowerCase().includes(keyword) && !room.building.toLowerCase().includes(keyword)) return false;
        return true;
      });
    },

    async day(date, buildingId) {
      if (!validImnuDate(date)) throw new ParseError('rooms.day', '请选择有效日期');
      const info = await metadata();
      const building = info.data.buildings.find(b => b.id === buildingId);
      if (!building?.campusId) throw new ParseError('rooms.day', '无法确定教学楼所在校区');
      const { week, weekday } = dateToImnuWeekDay(date, effectiveCalendar(info));
      const allPeriods = info.data.periods?.length ? info.data.periods : ROOM_PERIODS;

      const cacheKey = JSON.stringify([ctx.client.route, info.term ?? '', week, weekday, buildingId]);
      const now = ctx.clock.now().getTime();
      const hit = days.get(cacheKey);
      if (hit && hit.until > now) return hit.value;
      for (const [k, entry] of days) if (entry.until <= now) days.delete(k);

      const task = (async (): Promise<RoomDay[]> => {
        const freePeriodsByRoom = new Map<string, Set<number>>();
        const roomsById = new Map<string, Room>();
        for (const room of info.buildingRooms[buildingId] ?? []) {
          roomsById.set(room.id, room);
        }

        for (let i = 0; i < allPeriods.length; i += 4) {
          const batch = allPeriods.slice(i, i + 4);
          const batchRooms = await Promise.all(
            batch.map(period =>
              fetchAllPages(
                { campusId: building.campusId, buildingIds: [buildingId], weeks: [week], weekdays: [weekday], periods: [period] },
                info.typeMap,
                building.campusId,
              )),
          );
          for (let j = 0; j < batch.length; j++) {
            const p = batch[j]!;
            for (const room of batchRooms[j]!) {
              if (!roomsById.has(room.id)) roomsById.set(room.id, room);
              const set = freePeriodsByRoom.get(room.id) ?? new Set<number>();
              set.add(p);
              freePeriodsByRoom.set(room.id, set);
            }
          }
        }

        return [...roomsById.values()].map(room => {
          const free = freePeriodsByRoom.get(room.id);
          return {
            roomId: room.id,
            busy: free ? allPeriods.filter(p => !free.has(p)) : [...allPeriods],
            room,
          };
        });
      })().catch(error => {
        if (days.get(cacheKey)?.value === task) days.delete(cacheKey);
        throw error;
      });

      days.set(cacheKey, { until: now + DAY_CACHE_TTL_MS, value: task });
      return task;
    },
  };

  return Object.assign(module, {
    async reloadMeta() {
      cached = null;
      pending = undefined;
      days.clear();
      const reading = ctx.persist.get<CachedMeta>(ROOM_META_KEY);
      stored = reading;
      try {
        const result = await reading;
        if (stored === reading && !pending && validMeta(result)) cached = result;
      } finally {
        if (stored === reading) stored = undefined;
      }
    },
    async clearMeta() {
      try { await pending; } finally {
        cached = null;
        days.clear();
        await ctx.persist.delete(ROOM_META_KEY);
      }
    },
    async favorites() { return await ctx.persist.get<string[]>(favoritesKey) ?? []; },
    setFavorites(ids: string[]) { return ctx.persist.set(favoritesKey, [...new Set(ids)]); },
  });
}
