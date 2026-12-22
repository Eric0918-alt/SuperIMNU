import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_PERIODS,
  buildingsOf,
  dateText,
  dateWeekInfo,
  dayRows,
  defaultPeriods,
  filterRooms,
  freeText,
  groupRooms,
  intersect,
  periodsOf,
  periodsText,
  presets,
  roomTypesIn,
  runs,
  toggleFav,
  weekdaysText,
  weeksText,
} from '../../src/pages/rooms/logic.ts';
import type { Room } from '../../src/types.ts';

const room = (id: string, o: Partial<Room> = {}): Room => ({
  id, name: id, building: '行知楼', buildingId: '23', campusId: '2', seats: 72, type: '多媒体教室', special: false, ...o,
});

test('节次统一默认 1–10 节并支持动态适配；连续区间与文案格式化', () => {
  assert.equal(ALL_PERIODS.length, 10);
  assert.deepEqual(periodsOf([], undefined), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(periodsOf([], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(runs([5, 1, 2, 3, 9, 10, 3], 10), [[1, 3], [5, 5], [9, 10]]);
  assert.deepEqual(runs([0, 11, 2.5, 7], 10), [[7, 7]], '越界与非整数丢弃');
  assert.equal(periodsText([1, 2, 5, 9, 10], 10), '第 1–2、5、9–10 节');
  assert.equal(periodsText([], 10), '');
  assert.equal(weeksText([17]), '第 17 周');
  assert.equal(weeksText([17, 18, 20]), '第 17–18、20 周');
  assert.equal(weekdaysText([1, 3, 5]), '周一、周三、周五');
  assert.equal(weekdaysText([1, 2, 3, 4, 5, 6, 7]), '周一至周日');
  assert.equal(presets([]).find(p => p.id === 'all')!.periods.length, 10);
  assert.equal(freeText([]), '全天空闲');
  assert.equal(freeText([1, 2, 10]), '第 3–9 节空闲');
  assert.equal(freeText(ALL_PERIODS), '全天占用');
});

test('日期↔周次换算与学期边界判断', () => {
  const cal = { termStart: '2026-08-31', weeks: 19 };
  const inTerm = dateWeekInfo('2026-12-22', cal);
  assert.equal(inTerm.week, 17);
  assert.equal(inTerm.weekday, 2);
  assert.equal(inTerm.inTerm, true);
  assert.equal(inTerm.termEnd, '2027-01-10');

  const outTerm = dateWeekInfo('2027-01-15', cal);
  assert.equal(outTerm.week, 20);
  assert.equal(outTerm.inTerm, false);

  const noCal = dateWeekInfo('2026-12-22', null);
  assert.equal(noCal.week, null);
  assert.equal(noCal.inTerm, false);

  assert.equal(dateText('2026-12-22', '2026-12-22', 17), '今天 周二 · 第 17 周');
  assert.equal(dateText('2026-12-23', '2026-12-22'), '明天 周三');
  assert.equal(dateText('2026-12-24', '2026-12-22'), '后天 周四');
  assert.equal(dateText('2027-01-01', '2026-12-31'), '明天 周五');
});

test('多段交集、收藏楼宇、非自习楼宇隐藏与结果即时筛选', () => {
  const a = [room('r1'), room('r2'), room('r3')], b = [room('r3'), room('r1')];
  assert.deepEqual(intersect([a, b]).map(r => r.id), ['r1', 'r3']);

  let favs: string[] = [];
  for (let i = 0; i < 60; i++) favs = toggleFav(favs, 'b' + i);
  assert.equal(favs.length, 60);
  favs = toggleFav(favs, 'b3');
  assert.equal(favs.includes('b3'), false);

  const meta = {
    campuses: [{ id: '1', name: '赛罕校区' }, { id: '2', name: '盛乐校区' }],
    types: [],
    buildings: [
      { id: '23', name: '行知楼', campusId: '2', special: false },
      { id: '37', name: '大数据楼', campusId: '2', special: false },
      { id: '25', name: '体育场馆(盛乐校区)', campusId: '2', special: true },
      { id: '01', name: '田家炳教育书院', campusId: '1', special: false },
    ],
  };
  assert.deepEqual(buildingsOf(meta, '2', ['37'], true).map(b => b.id), ['37', '23'], '排除专用隐藏体育场馆并收藏置顶');
  assert.deepEqual(buildingsOf(meta, '2', ['37'], false).map(b => b.id), ['37', '25', '23'], '关闭排除专用后显示全部本校区楼宇');

  const list = [
    room('1', { name: '行知楼101', seats: 72, type: '多媒体教室' }),
    room('2', { name: '行知楼108', seats: 120, type: '智慧教室' }),
    room('3', { name: '大数据楼214机房', building: '大数据楼', buildingId: '37', seats: 60, type: '计算机房', special: true }),
  ];
  assert.deepEqual(roomTypesIn(list), ['多媒体教室', '计算机房', '智慧教室']);
  assert.deepEqual(filterRooms(list, { keyword: '108' }).map(r => r.id), ['2']);
  assert.deepEqual(filterRooms(list, { roomType: '多媒体教室' }).map(r => r.id), ['1']);
  const g = groupRooms(list, new Set(['大数据楼']), 'seats');
  assert.deepEqual(g.map(x => [x.building, x.buildingId, x.fav]), [['大数据楼', '37', true], ['行知楼', '23', false]]);
  assert.deepEqual(g[1]!.rooms.map(r => r.id), ['2', '1']);
});

test('1–10 节作息预设与默认节次', () => {
  const ps = [
    { n: 1, start: '08:20', end: '09:05' }, { n: 2, start: '09:15', end: '10:00' },
    { n: 3, start: '10:20', end: '11:05' }, { n: 4, start: '11:15', end: '12:00' },
    { n: 5, start: '14:30', end: '15:15' }, { n: 6, start: '15:25', end: '16:10' },
    { n: 7, start: '16:30', end: '17:15' }, { n: 8, start: '17:25', end: '18:10' },
    { n: 9, start: '19:00', end: '19:45' }, { n: 10, start: '19:55', end: '20:40' },
  ];
  const pre = Object.fromEntries(presets(ps).map(p => [p.id, p.periods]));
  assert.deepEqual(pre.am, [1, 2, 3, 4]);
  assert.deepEqual(pre.pm, [5, 6, 7, 8]);
  assert.deepEqual(pre.ev, [9, 10]);
  assert.deepEqual(pre.all, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(defaultPeriods(ps, 10 * 60 + 25, true), [3, 4]);
  assert.deepEqual(defaultPeriods(ps, 20 * 60 + 10, true), [10]);
  assert.deepEqual(defaultPeriods(ps, 22 * 60, true), [1, 2]);
  assert.deepEqual(defaultPeriods(ps, 10 * 60, false), [1, 2]);
});

test('全天视图行：优先用 RoomDay.room 元数据，支持排除专用/仅看有空闲/关键词并置顶焦点教室', () => {
  const r1 = room('r1', { name: '行知楼101', seats: 72 });
  const r2 = room('r2', { name: '行知楼102', seats: 120 });
  const r3 = room('r3', { name: '行知楼304机房', seats: 60, type: '计算机房', special: true });
  const day = [
    { roomId: 'r1', busy: [3, 4], room: r1 },
    { roomId: 'r2', busy: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], room: r2 },
    { roomId: 'r3', busy: [], room: r3 },
  ];
  const allRegular = dayRows(day, new Map(), 'r2', { excludeSpecial: true });
  assert.deepEqual(allRegular.map(x => [x.id, x.name, x.freeCount]), [
    ['r2', '行知楼102', 0],
    ['r1', '行知楼101', 8],
  ]);
  const onlyFree = dayRows(day, new Map(), undefined, { excludeSpecial: true, onlyFree: true });
  assert.deepEqual(onlyFree.map(x => x.id), ['r1']);
  const search = dayRows(day, new Map(), undefined, { excludeSpecial: false, keyword: '机房' });
  assert.deepEqual(search.map(x => x.id), ['r3']);
});
