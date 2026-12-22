import assert from 'node:assert/strict';
import test from 'node:test';
import type { Calendar, Prefs } from '../../src/api.ts';
import type { Persist, Response, SchoolClient } from '../../src/internal.ts';
import { ParseError } from '../../src/internal.ts';
import { createDemo } from '../../src/demo/index.ts';
import {
  buildImnuRoomForm,
  dateToImnuWeekDay,
  isNonStudyBuilding,
  isSpecialImnuRoom,
  parseImnuRoomEntryHtml,
  parseImnuRoomPage,
  parseImnuRoomPeriods,
  parseImnuRoomRow,
} from '../../src/rooms/imnu.ts';
import { createRoomsModule, ROOM_META_KEY, ROOM_META_TTL_MS, ROOM_PERIODS } from '../../src/rooms/index.ts';

function memoryPersist(): Persist {
  const data = new Map<string, unknown>();
  return {
    async get<T>(name: string) { return (data.get(name) as T | undefined) ?? null; },
    async set(name: string, value: unknown) { data.set(name, structuredClone(value)); },
    async delete(name: string) { data.delete(name); },
  };
}

function makeResponse(body: string, status = 200, url = 'https://jwxt.imnu.edu.cn/'): Response {
  const bytes = new TextEncoder().encode(body);
  return {
    status,
    url,
    headers: new Map(),
    bytes,
    text: () => body,
    json: <T>() => JSON.parse(body) as T,
  };
}

const SAMPLE_ENTRY_HTML = `
<div><label>当前学年学期：</label><span>2026-2027-1</span></div>
<select id="xqdm" name="xqdm">
  <option value="">请选择</option>
  <option value="1">赛罕校区</option>
  <option value="2">盛乐校区</option>
</select>
<select id="jxldm" name="jxldm">
  <option value="">请选择</option>
  <option value="23">行知楼</option>
  <option value="37">大数据楼</option>
  <option value="38">餐饮大楼</option>
  <option value="01">田家炳教育书院</option>
  <option value="26">操场(盛乐校区)</option>
</select>
<select id="jslx" name="jslx">
  <option value="">请选择</option>
  <option value="24">多媒体教室</option>
  <option value="30">一般教室</option>
  <option value="20">智慧教室</option>
  <option value="32">计算机房</option>
  <option value="03">实验室</option>
</select>
<div id="kxzc">
  <button id="zc17">17</button>
  <button id="zc18">18</button>
  <button id="zc19">19</button>
</div>
<script>
var colJslx = { formatterValue: \`24:多媒体教室;32:计算机房;30:一般教室;03:实验室;20:智慧教室;37:办公室;05:多媒体\` };
</script>
`;

const SAMPLE_PERIODS = Array.from({ length: 10 }, (_, i) => ({
  jc: String(i + 1),
  djs: `${Math.ceil((i + 1) / 2)}(${Math.ceil((i + 1) / 2) * 2 - 1}~${Math.ceil((i + 1) / 2) * 2})`,
}));

const CALENDAR: Calendar = {
  termId: '2026-2027-1',
  termName: '2026-2027学年 第1学期',
  termStart: '2026-08-31',
  weeks: 19,
  source: 'school',
};

const CAMPUS1_CATALOG = [
  { id: '10101', jsmc: '田家炳204', jsbh: '101204', jslx: '24', jxldm: '01', jxlmc: '田家炳教育书院', xqdm: '1', xqmc: '赛罕校区', zdskrnrs: 90, ksrnrs: 45, szlc: '2' },
];
const CAMPUS2_CATALOG = [
  { id: '223101', jsmc: '行知楼101', jsbh: '223101', jslx: '24', jxldm: '23', jxlmc: '行知楼', xqdm: '2', xqmc: '盛乐校区', zdskrnrs: 72, ksrnrs: 30, szlc: '1', gnqmc: '盛乐校区 - 多媒体教室' },
  { id: '223102', jsmc: '行知楼102', jsbh: '223102', jslx: '30', jxldm: '23', jxlmc: '行知楼', xqdm: '2', xqmc: '盛乐校区', zdskrnrs: 120, ksrnrs: 60, szlc: '1' },
  { id: '223304', jsmc: '行知楼304机房', jsbh: '223304', jslx: '32', jxldm: '23', jxlmc: '行知楼', xqdm: '2', xqmc: '盛乐校区', zdskrnrs: 60, ksrnrs: 30, szlc: '3' },
  { id: '237108', jsmc: '大数据楼108智慧教室', jsbh: '237108', jslx: '20', jxldm: '37', jxlmc: '大数据楼', xqdm: '2', xqmc: '盛乐校区', zdskrnrs: 80, ksrnrs: 40, szlc: '1' },
  { id: '238101', jsmc: '101食品雕刻实验室', jsbh: '238101', jslx: '03', jxldm: '38', jxlmc: '餐饮大楼', xqdm: '2', xqmc: '盛乐校区', zdskrnrs: 40, ksrnrs: 40, szlc: '1' },
];

test('parseImnuRoomEntryHtml & parseImnuRoomPeriods & isSpecialImnuRoom', () => {
  const entry = parseImnuRoomEntryHtml(SAMPLE_ENTRY_HTML);
  assert.equal(entry.term, '2026-2027-1');
  assert.deepEqual(entry.campuses, [{ id: '1', name: '赛罕校区' }, { id: '2', name: '盛乐校区' }]);
  assert.deepEqual(entry.availableWeeks, [17, 18, 19]);
  assert.equal(entry.typeMap['37'], '办公室');
  assert.equal(entry.typeMap['05'], '多媒体');

  assert.deepEqual(parseImnuRoomPeriods(SAMPLE_PERIODS), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(ROOM_PERIODS, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  const regular = parseImnuRoomRow(CAMPUS2_CATALOG[0], entry.typeMap, '2')!;
  assert.equal(regular.name, '行知楼101');
  assert.equal(regular.type, '多媒体教室');
  assert.equal(regular.seats, 72);
  assert.equal(regular.examSeats, 30);
  assert.equal(regular.floor, '1层');
  assert.equal(regular.special, false);

  const zeroFloor = parseImnuRoomRow({ ...CAMPUS2_CATALOG[0], szlc: '0' }, entry.typeMap, '2')!;
  assert.equal(zeroFloor.floor, undefined);

  const lab = parseImnuRoomRow(CAMPUS2_CATALOG[4], entry.typeMap, '2')!;
  assert.equal(lab.type, '实验室');
  assert.equal(lab.special, true);
  assert.equal(isSpecialImnuRoom({ typeCode: '20', type: '智慧教室', name: '大数据楼108智慧教室', building: '大数据楼' }), false);
  assert.equal(isNonStudyBuilding('餐饮大楼', [lab]), true);
  assert.equal(isNonStudyBuilding('盛乐线上授课、调课', []), true);
  assert.equal(isNonStudyBuilding('行知楼', [regular, lab]), false);
});

test('dateToImnuWeekDay 校验学期边界与日期换算', () => {
  // 2026-08-31 为第 1 周周一；2026-12-22 为第 17 周周二
  assert.deepEqual(dateToImnuWeekDay('2026-08-31', CALENDAR), { week: 1, weekday: 1 });
  assert.deepEqual(dateToImnuWeekDay('2026-12-22', CALENDAR), { week: 17, weekday: 2 });
  assert.deepEqual(dateToImnuWeekDay('2027-01-10', CALENDAR), { week: 19, weekday: 7 });
  assert.throws(() => dateToImnuWeekDay('2027-01-11', CALENDAR), /第 1–19 周/);
  assert.throws(() => dateToImnuWeekDay('2026-08-30', CALENDAR), /第 1–19 周/);
  assert.throws(() => dateToImnuWeekDay('2026-12-22', null), /校历/);
});

test('buildImnuRoomForm & parseImnuRoomPage', () => {
  const form = buildImnuRoomForm({
    campusId: '2',
    buildingIds: ['23', '37', '23'],
    weeks: [18, 17],
    weekdays: [4, 2],
    periods: [5, 1, 2],
    minSeats: 60,
    roomTypeCode: '24',
  });
  assert.equal(form.xqdm, '2');
  assert.equal(form.jxldm, '23,37');
  assert.equal(form.zcStr, '17,18');
  assert.equal(form.xqStr, '2,4');
  assert.equal(form.jcStr, '1,2,5');
  assert.equal(form.jsrlMin, '60');
  assert.equal(form.jslx, '24');
  assert.equal(form['page.size'], 500);

  assert.throws(() => parseImnuRoomPage({ ret: -1, msg: '参数错误' }), ParseError);
  assert.throws(() => parseImnuRoomPage({ page: 1 }), ParseError);
});

test('createRoomsModule：加载元数据与 24h 缓存、双模式查询、楼宇当日 1–10 节完整矩阵与 5 分钟缓存', async () => {
  const persist = memoryPersist();
  let now = Date.parse('2026-12-22T09:00:00+08:00');
  const requests: Array<{ method: string; path: string; form?: Record<string, string | number> }> = [];

  const client: SchoolClient = {
    route: 'direct',
    rewrite: u => u,
    stats: () => ({ requests: requests.length, totalMs: 0 }),
    async emap() { throw new Error('unexpected emap call'); },
    async request(method, url, options) {
      const u = new URL(url);
      const path = u.pathname + u.search;
      requests.push({ method, path, form: options?.form as Record<string, string | number> | undefined });
      if (u.pathname === '/admin/xsd/pkgl/kjscx/kjscx') return makeResponse(SAMPLE_ENTRY_HTML, 200, url);
      if (u.pathname === '/admin/xsd/pkgl/kjscx/getXnxqByJcxx') return makeResponse(JSON.stringify(SAMPLE_PERIODS), 200, url);
      if (u.pathname === '/admin/xsd/pkgl/kjscx/getKxjscx') {
        const f = (options?.form ?? {}) as Record<string, string | number>;
        const xqdm = String(f.xqdm ?? '');
        const jxldm = String(f.jxldm ?? '');
        const zcStr = String(f.zcStr ?? '');
        const jcStr = String(f.jcStr ?? '');
        const catalog = xqdm === '1' ? CAMPUS1_CATALOG : CAMPUS2_CATALOG;
        const bFilter = jxldm ? new Set(jxldm.split(',')) : null;
        let rows = catalog.filter(r => !bFilter || bFilter.has(r.jxldm));
        if (zcStr) {
          // 模拟：行知楼102 全天被占；行知楼101 在第 3,4 节被占；其余空闲
          const periods = jcStr ? jcStr.split(',').map(Number) : [];
          rows = rows.filter(r => {
            if (r.id === '223102') return false;
            if (r.id === '223101' && periods.some(p => p === 3 || p === 4)) return false;
            return true;
          });
        }
        return makeResponse(JSON.stringify({ page: 1, total: rows.length, totalPages: 1, results: rows }), 200, url);
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  const rooms = createRoomsModule({
    client,
    persist,
    clock: { now: () => new Date(now) },
    termId: () => CALENDAR.termId,
    calendar: () => CALENDAR,
  });

  // 1. 首次 meta() 拉取入口、节次与两校区全量目录，精确构建校区↔楼宇归属与专用标记
  const meta = await rooms.meta();
  assert.deepEqual(meta.campuses.map(c => c.id), ['1', '2']);
  assert.deepEqual(meta.periods, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const xz = meta.buildings.find(b => b.id === '23')!;
  const cy = meta.buildings.find(b => b.id === '38')!;
  const tjb = meta.buildings.find(b => b.id === '01')!;
  const cc = meta.buildings.find(b => b.id === '26')!;
  assert.equal(xz.campusId, '2');
  assert.equal(xz.special, false);
  assert.equal(xz.roomCount, 3);
  assert.equal(cy.campusId, '2');
  assert.equal(cy.special, true, '餐饮大楼内全为实验室，标记为非自习楼宇');
  assert.equal(tjb.campusId, '1');
  assert.equal(cc.campusId, '2');
  assert.equal(cc.special, true);
  assert.ok(await persist.get(ROOM_META_KEY));

  // 24h 内再次调用 meta() 命中缓存不发请求
  const reqBeforeMeta2 = requests.length;
  await rooms.meta();
  assert.equal(requests.length, reqBeforeMeta2);

  // 2. 按日期 + 不连续多节次（1,2,5）单次请求查询 + 排除专用教室
  const foundDate = await rooms.query({
    date: '2026-12-22',
    periods: [1, 5],
    periodList: [1, 2, 5],
    campusId: '2',
    buildingIds: ['23', '37'],
    excludeSpecial: true,
  });
  const lastQuery = requests.at(-1)!;
  assert.equal(lastQuery.form?.zcStr, '17');
  assert.equal(lastQuery.form?.xqStr, '2');
  assert.equal(lastQuery.form?.jcStr, '1,2,5');
  assert.equal(lastQuery.form?.jxldm, '23,37');
  assert.deepEqual(foundDate.map(r => r.id).sort(), ['223101', '237108']);

  // 3. 按周次 + 星期多选模式查询
  const foundWeek = await rooms.query({
    weeks: [17, 18],
    weekdays: [2, 4],
    periods: [3, 4],
    campusId: '2',
    buildingIds: ['23'],
    excludeSpecial: false,
  });
  const weekReq = requests.at(-1)!;
  assert.equal(weekReq.form?.zcStr, '17,18');
  assert.equal(weekReq.form?.xqStr, '2,4');
  assert.equal(weekReq.form?.jcStr, '3,4');
  assert.deepEqual(foundWeek.map(r => r.id), ['223304']);

  // 4. 楼宇当日 1–10 节完整占用矩阵（包含全天占用的 行知楼102 与元数据）
  const reqBeforeDay = requests.length;
  const day = await rooms.day('2026-12-22', '23');
  assert.equal(requests.length - reqBeforeDay, 10, '1–10 节共 10 次查询');
  const byId = new Map(day.map(d => [d.roomId, d]));
  assert.deepEqual(byId.get('223101')?.busy, [3, 4]);
  assert.equal(byId.get('223101')?.room?.name, '行知楼101');
  assert.deepEqual(byId.get('223102')?.busy, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], '全天占用教室仍完整返回');
  assert.deepEqual(byId.get('223304')?.busy, []);

  // 5 分钟内重复查询同楼同日命中内存缓存
  const reqBeforeDay2 = requests.length;
  await rooms.day('2026-12-22', '23');
  assert.equal(requests.length, reqBeforeDay2);

  // 超过 5 分钟后缓存过期重新拉取
  now += 300_001;
  await rooms.day('2026-12-22', '23');
  assert.equal(requests.length - reqBeforeDay2, 10);

  // 超过 24h 后 reload/meta 触发刷新
  now += ROOM_META_TTL_MS + 1;
  const reqBeforeExpiredMeta = requests.length;
  await rooms.meta();
  assert.ok(requests.length > reqBeforeExpiredMeta);
});

test('分页不完整时拒绝返回残缺结果', async () => {
  const client: SchoolClient = {
    route: 'direct',
    rewrite: u => u,
    stats: () => ({ requests: 0, totalMs: 0 }),
    async emap() { throw new Error('unexpected'); },
    async request(_method, url, options) {
      const u = new URL(url);
      if (u.pathname === '/admin/xsd/pkgl/kjscx/kjscx') return makeResponse(SAMPLE_ENTRY_HTML, 200, url);
      if (u.pathname === '/admin/xsd/pkgl/kjscx/getXnxqByJcxx') return makeResponse(JSON.stringify(SAMPLE_PERIODS), 200, url);
      const f = (options?.form ?? {}) as Record<string, string | number>;
      if (!f.zcStr) {
        const list = f.xqdm === '1' ? CAMPUS1_CATALOG : CAMPUS2_CATALOG;
        return makeResponse(JSON.stringify({ page: 1, total: list.length, totalPages: 1, results: list }), 200, url);
      }
      // 声称 total=50 但只返回 1 条且 totalPages=1
      return makeResponse(JSON.stringify({ page: 1, total: 50, totalPages: 1, results: [CAMPUS2_CATALOG[0]] }), 200, url);
    },
  };
  const rooms = createRoomsModule({
    client,
    persist: memoryPersist(),
    clock: { now: () => new Date('2026-12-22T09:00:00+08:00') },
    termId: () => CALENDAR.termId,
    calendar: () => CALENDAR,
  });
  await assert.rejects(
    () => rooms.query({ date: '2026-12-22', periods: [1, 2], campusId: '2' }),
    /未获取完整/,
  );
});

test('演示模式离线空教室与楼宇当日占用', async () => {
  const prefs: Prefs = {
    theme: 'system', route: 'direct', gpaRule: 'auto', cohort: 2024, defaultScheme: 'comprehensive',
    applyAdjustments: true, classReminderMinutes: null, lockscreenNextClass: false, roomFavorites: [],
    noticeChannels: [], updateChannel: 'stable',
  };
  const demo = createDemo(new Date('2026-10-27T10:00:00+08:00'), prefs);
  const meta = await demo.rooms.meta();
  assert.deepEqual(meta.campuses.map(c => c.name), ['赛罕校区', '盛乐校区']);
  assert.deepEqual(meta.periods, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  const dateRes = await demo.rooms.query({
    date: '2026-10-27',
    periods: [1, 2],
    campusId: '2',
    buildingIds: ['23'],
    excludeSpecial: true,
  });
  assert.ok(dateRes.every(r => !r.special && r.buildingId === '23'));

  const weekRes = await demo.rooms.query({
    weeks: [7, 8],
    weekdays: [2],
    periods: [1, 2],
    campusId: '2',
    buildingIds: ['23'],
    excludeSpecial: true,
  });
  assert.ok(weekRes.length <= dateRes.length);

  const day = await demo.rooms.day('2026-10-27', '23');
  assert.equal(day.length, 12);
  assert.ok(day.some(d => d.busy.length === 10), '包含全天占用的示例教室');
  assert.ok(day.every(d => Boolean(d.room?.name)));
});
