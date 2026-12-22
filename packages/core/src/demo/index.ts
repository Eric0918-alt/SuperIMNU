import type { NoticeDetail, Prefs } from '../api.ts';
import { makeGrades } from '../grades/index.ts';
import { examStatus } from '../jwxt/exam-status.ts';
import { blankSaved, moduleIds } from '../state.ts';
import type { SavedState } from '../state.ts';
import { parseWeeks, slotFrom } from '../timetable/index.ts';
import { addDays, localISO, mondayOf } from '../timetable/time.ts';
import { courses, grades, exams, gpaItems, plan, groups, planCourses } from './data.ts';

const notices = [
  ['demo-cs-1', 'college:cs-tzgg', '计算机科学技术学院关于开展2026年度研究生中期考核的通知', '计算机科学技术学院·通知公告', '请相关研究生按时在研究生管理信息系统提交中期考核材料。', true, true, 'list'],
  ['demo-cs-2', 'college:cs-tzgg', '计算机科学技术学院2026年度国家奖学金评审结果公示', '计算机科学技术学院·通知公告', '公示期已结束，本条目来自本地归档与历史编号回溯，仍可查看完整正文。', false, false, 'scan'],
  ['demo-cs-3', 'college:cs-xydt', '我院学子在第十九届中国大学生计算机设计大赛中斩获佳绩', '计算机科学技术学院·学院动态', '我院多支参赛队伍获省级一等奖并晋级国赛。', false, true, 'list'],
] as const;

export function createDemo(now: Date, prefs: Prefs): { state: SavedState; details: Map<string, NoticeDetail> } {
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
  return { state, details };
}
