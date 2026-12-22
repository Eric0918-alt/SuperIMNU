import type { Calendar, NoticeDetail, Prefs, Room, RoomDay, RoomMeta, RoomQuery, SuperJLU } from '../api.ts';
import { makeGrades } from '../grades/index.ts';
import { ParseError } from '../internal.ts';
import { examStatus } from '../jwxt/exam-status.ts';
import { dateToImnuWeekDay, IMNU_DEFAULT_PERIODS, IMNU_ROOM_TYPES, isSpecialImnuRoom, validImnuDate } from '../rooms/imnu.ts';
import { roomMatches } from '../rooms/search.ts';
import { blankSaved, moduleIds } from '../state.ts';
import type { SavedState } from '../state.ts';
import { parseWeeks, slotFrom } from '../timetable/index.ts';
import { addDays, localISO, mondayOf } from '../timetable/time.ts';
import { courses, demoRoomBuildings, demoRoomCampuses, exams, gpaItems, grades, groups, plan, planCourses } from './data.ts';

const notices = [
  ['demo-cs-1', 'college:cs-tzgg', '计算机科学技术学院关于开展2026年度研究生中期考核的通知', '计算机科学技术学院·通知公告', '请相关研究生按时在研究生管理信息系统提交中期考核材料。', true, true, 'list'],
  ['demo-cs-2', 'college:cs-tzgg', '计算机科学技术学院2026年度国家奖学金评审结果公示', '计算机科学技术学院·通知公告', '公示期已结束，本条目来自本地归档与历史编号回溯，仍可查看完整正文。', false, false, 'scan'],
  ['demo-cs-3', 'college:cs-xydt', '我院学子在第十九届中国大学生计算机设计大赛中斩获佳绩', '计算机科学技术学院·学院动态', '我院多支参赛队伍获省级一等奖并晋级国赛。', false, true, 'list'],
] as const;

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function createDemoRooms(calendar: Calendar): Pick<SuperJLU['rooms'], 'meta' | 'query' | 'day'> {
  const periods = [...IMNU_DEFAULT_PERIODS];
  const roomsByBuilding = new Map<string, Room[]>();

  for (let bi = 0; bi < demoRoomBuildings.length; bi++) {
    const b = demoRoomBuildings[bi]!;
    const list: Room[] = [];
    if (b.special) {
      for (let idx = 1; idx <= 3; idx++) {
        const name = `${b.name}${idx}号场地`;
        list.push({
          id: `demo-${b.id}-0${idx}`,
          name,
          building: b.name,
          buildingId: b.id,
          campusId: b.campusId,
          seats: 60,
          type: '体育教室',
          floor: '1层',
          special: true,
        });
      }
    } else {
      for (let floor = 1; floor <= 3; floor++) {
        for (let num = 1; num <= 4; num++) {
          const code = floor === 3 && num === 4 ? '32' : floor === 2 && num === 4 ? '03' : num === 3 ? '20' : num === 1 ? '24' : '30';
          const type = IMNU_ROOM_TYPES[code] ?? '多媒体教室';
          const suffix = code === '32' ? '机房' : code === '03' ? '实验室' : code === '20' ? '智慧教室' : '';
          const name = `${b.name}${floor}0${num}${suffix}`;
          const seats = num === 1 ? 150 : num === 2 ? 100 : num === 3 ? 72 : 56;
          list.push({
            id: `demo-${b.id}-${floor}0${num}`,
            name,
            building: b.name,
            buildingId: b.id,
            campusId: b.campusId,
            seats,
            examSeats: Math.floor(seats / 2),
            type,
            floor: `${floor}层`,
            special: isSpecialImnuRoom({ typeCode: code, type, name, building: b.name }),
          });
        }
      }
    }
    roomsByBuilding.set(b.id, list);
  }

  const metaData: RoomMeta = {
    campuses: demoRoomCampuses.map(c => ({ ...c })),
    buildings: demoRoomBuildings.map(b => ({ ...b, roomCount: roomsByBuilding.get(b.id)?.length ?? 0 })),
    types: ['24', '30', '20', '32', '03', '14'].map(id => ({ id, name: IMNU_ROOM_TYPES[id]! })),
    periods,
    term: calendar.termId,
    weeks: calendar.weeks,
    availableWeeks: Array.from({ length: calendar.weeks }, (_, i) => i + 1),
  };

  // 以每大节（1-2, 3-4, 5-6, 7-8, 9-10）为主确定占用；每栋楼保留第 1 层 102 为全天占用示例
  function isBusy(room: Room, week: number, weekday: number, period: number): boolean {
    if (room.id.endsWith('-102') && !room.special) return true;
    const block = Math.ceil(period / 2);
    return hashStr(`${room.id}|${week}|${weekday}|${block}`) % 3 === 0;
  }

  return {
    async meta() {
      return {
        ...metaData,
        campuses: metaData.campuses.map(c => ({ ...c })),
        buildings: metaData.buildings.map(b => ({ ...b })),
        types: metaData.types.map(t => ({ ...t })),
      };
    },
    async query(q: RoomQuery) {
      if (!q.campusId) throw new ParseError('rooms.query', '请选择校区');
      const targetPeriods = q.periodList?.length
        ? [...new Set(q.periodList)].sort((a, b) => a - b)
        : Array.from({ length: Math.max(0, q.periods[1] - q.periods[0] + 1) }, (_, i) => q.periods[0] + i);
      if (!targetPeriods.length || targetPeriods.some(p => !periods.includes(p))) {
        throw new ParseError('rooms.query', '节次应在 1–10 且起始不得晚于结束');
      }
      let weeks: number[];
      let weekdays: number[];
      if (q.weeks?.length || q.weekdays?.length) {
        weeks = [...new Set(q.weeks ?? [])];
        weekdays = [...new Set(q.weekdays ?? [])];
        if (!weeks.length || !weekdays.length) throw new ParseError('rooms.query', '请选择周次与星期');
      } else {
        if (!q.date) throw new ParseError('rooms.query', '请选择有效日期');
        const resolved = dateToImnuWeekDay(q.date, calendar);
        weeks = [resolved.week];
        weekdays = [resolved.weekday];
      }
      const buildingIds = q.buildingIds?.length
        ? q.buildingIds
        : metaData.buildings.filter(b => b.campusId === q.campusId).map(b => b.id);
      const typeName = q.roomType ? metaData.types.find(t => t.id === q.roomType || t.name === q.roomType)?.name : undefined;
      const kw = q.keyword?.trim().toLowerCase() ?? '';

      const out: Room[] = [];
      for (const bId of buildingIds) {
        for (const room of roomsByBuilding.get(bId) ?? []) {
          if (room.campusId !== q.campusId) continue;
          if (q.excludeSpecial && room.special) continue;
          if (!roomMatches(room, q, typeName)) continue;
          if (kw && !room.name.toLowerCase().includes(kw) && !room.building.toLowerCase().includes(kw)) continue;
          const occupied = weeks.some(w => weekdays.some(d => targetPeriods.some(p => isBusy(room, w, d, p))));
          if (!occupied) out.push({ ...room });
        }
      }
      return out;
    },
    async day(date: string, buildingId: string): Promise<RoomDay[]> {
      if (!validImnuDate(date)) throw new ParseError('rooms.day', '请选择有效日期');
      const { week, weekday } = dateToImnuWeekDay(date, calendar);
      const list = roomsByBuilding.get(buildingId);
      if (!list) throw new ParseError('rooms.day', '无法确定教学楼所在校区');
      return list.map(room => ({
        roomId: room.id,
        busy: periods.filter(p => isBusy(room, week, weekday, p)),
        room: { ...room },
      }));
    },
  };
}

export function createDemo(now: Date, prefs: Prefs): {
  state: SavedState;
  details: Map<string, NoticeDetail>;
  rooms: Pick<SuperJLU['rooms'], 'meta' | 'query' | 'day'>;
} {
  const stamp = localISO(now), today = stamp.slice(0, 10);
  const start = addDays(mondayOf(today), -42);
  const year = Number(start.slice(0, 4)), term = `${year}-${year + 1}-1`;
  const details = new Map<string, NoticeDetail>(notices.map(([id, source, title, dept, text, pinned, listed, origin], i) => [id, {
    id, title, dept, source, publishedAt: addDays(today, -i * 5) + 'T09:00:00', pinned, url: '', read: false, matched: [],
    listed, origin,
    text, html: '<p>' + text + '</p>', attachments: [], images: [],
  }]));
  const state = blankSaved({ ...prefs, cohort: 2024, major: '计算机科学与技术' });
  state.term = term;
  state.account = { username: 'demo', name: '演示账号', studentId: '2024000001', college: '计算机科学技术学院', major: '计算机科学与技术', cohort: 2024 };
  state.schoolCalendar = { termId: term, termName: term, termStart: start, weeks: 20, source: 'school' };
  state.schoolSlots = courses.map(([name, teacher, place, weekday, from, to, weeks]) =>
    slotFrom({ name, teacher, place, weekday, periods: [from, to], weeks: parseWeeks(weeks), source: 'school' }));
  state.schoolGrades = makeGrades(grades.map(([name, credit, scoreText, term]) => ({
    name, credit, scoreText, term, nature: /创新/.test(name) ? '选修' : '必修',
  })));
  state.exams = exams.map(([name, begin, finish, place, seat, kind], i) => {
    const date = addDays(today, 2 + i * 5);
    const exam = { id: 'demo-exam-' + i, name, date, start: date + 'T' + begin, end: date + 'T' + finish, place, seat, kind };
    return { ...exam, status: examStatus(exam, stamp) };
  });
  state.officialGpa = { source: 'official', items: gpaItems, fetchedAt: stamp };
  const groupNames = new Map(groups.map(g => [g.code, g]));
  state.completion = { plan, groups, totalRequired: 160, totalEarned: 66, fetchedAt: stamp };
  state.plan = {
    nodes: groups,
    courses: planCourses.map(([groupCode, code, name, credit, statusRaw, term, score, point]) => {
      const g = groupNames.get(groupCode);
      return {
        code, name, credit, hours: '', nature: g?.nature ?? '', category: '', term, examType: '', dept: '',
        group: g?.name ?? '', groupCode, substituteFrom: '', substituteTo: '', score, point, statusRaw, selected: '',
      };
    }),
    fetchedAt: stamp,
  };
  state.notices = [...details.values()].map(({ html: _html, text: _text, attachments: _attachments, images: _images, ...item }) => item);
  for (const module of moduleIds) state.sync[module] = { status: 'ok', at: stamp };
  return { state, details, rooms: createDemoRooms(state.schoolCalendar) };
}
