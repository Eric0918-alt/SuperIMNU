import type { Calendar, Exam, Grade, Period } from '../api.ts';
import { finite, makeGrades } from '../grades/index.ts';
import { ParseError } from '../internal.ts';
import type { TimetableSlot } from '../timetable/index.ts';
import { examStatus } from './exam-status.ts';

const KCXZ_MAP: Record<string, string> = {
  '0': '其他',
  '1': '公共必修',
  '2': '通识必修',
  '3': '专业必修',
  '5': '专业选修',
  '6': '通识选修',
  '8': '教师教育选修',
  '11': '专业实践',
  '12': '综合创新实践',
  '13': '教师教育必修',
  '14': '基础实践',
  '15': '教育实践',
  '16': '公共选择性必修',
  '28': '通识必选',
  '51': '公共必修',
  '52': '公共必修',
  '53': '公共俄语',
  '54': '公共日语',
  '55': '公共英语',
  '97': '公共必修',
};

export function stripHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanCourseName(raw: unknown): string {
  return stripHtml(raw).replace(/^\[[^\]]+\]\s*/, '').trim();
}

export function formatTermName(termId: string): string {
  const m = /^(\d{4}-\d{4})-(\d+)$/.exec(termId.trim());
  if (!m) return termId;
  return `${m[1]}学年 第${m[2]}学期`;
}

export function parseImnuScheduleHtmlParams(html: string): { xhid: string; xqdm: string; studentName?: string } {
  const xhid = /id=["']xhid["'][^>]*value=["']([^"']+)["']/i.exec(html)?.[1]
    ?? /value=["']([^"']+)["'][^>]*id=["']xhid["']/i.exec(html)?.[1]
    ?? '';
  const xqdm = /id=["']xqdm["'][^>]*value=["']([^"']+)["']/i.exec(html)?.[1]
    ?? /value=["']([^"']+)["'][^>]*id=["']xqdm["']/i.exec(html)?.[1]
    ?? '2';
  const nameMatch = /学年第[123一二三]学期\s*([^\s<>"'()（）]{2,16})的课表/.exec(html);
  const studentName = nameMatch?.[1]?.trim() || undefined;
  return { xhid, xqdm, ...(studentName ? { studentName } : {}) };
}

export function parseImnuWeeks(zcstr: unknown, zc: unknown): number[] {
  const list = String(zcstr ?? '')
    .split(',')
    .map(v => Number(v.trim()))
    .filter(n => Number.isInteger(n) && n > 0 && n <= 40);
  if (list.length) return [...new Set(list)].sort((a, b) => a - b);
  const weeks = new Set<number>();
  for (const part of String(zc ?? '').split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) continue;
    const from = Number(m[1]);
    const to = Number(m[2] ?? m[1]);
    for (let w = from; w <= to && w <= 40; w++) {
      if (w > 0) weeks.add(w);
    }
  }
  return [...weeks].sort((a, b) => a - b);
}

export function parseImnuCalendarAndPeriods(payload: unknown, termId: string): { calendar: Calendar; periods: Period[] } {
  const raw = payload as {
    ret?: number;
    data?: {
      zclist?: Array<{ zc?: string | number; minrq?: string }>;
      jcsjszList?: Array<{ jc?: string | number; kssj?: string; jssj?: string }>;
    };
  };
  const data = raw?.data;
  if (!data) throw new ParseError('calendar', '校历接口返回为空');
  const zclist = Array.isArray(data.zclist) ? data.zclist : [];
  const firstWeek = zclist.find(z => String(z.zc ?? '').trim() === '1') ?? zclist[0];
  const rawStart = String(firstWeek?.minrq ?? '').trim();
  const termStart = /^\d{4}-\d{2}-\d{2}/.test(rawStart) ? rawStart.slice(0, 10) : null;
  const weeks = zclist.length > 0 ? zclist.length : 19;
  const calendar: Calendar = {
    termId,
    termName: formatTermName(termId),
    termStart,
    weeks,
    source: 'school',
  };

  const jcList = Array.isArray(data.jcsjszList) ? data.jcsjszList : [];
  const periods: Period[] = jcList
    .map(item => ({
      n: Number(item.jc),
      start: String(item.kssj ?? '').trim(),
      end: String(item.jssj ?? '').trim(),
    }))
    .filter(p => Number.isInteger(p.n) && p.n > 0 && /^\d{2}:\d{2}$/.test(p.start) && /^\d{2}:\d{2}$/.test(p.end))
    .sort((a, b) => a.n - b.n);

  return { calendar, periods };
}

export function parseImnuScheduleRows(payload: unknown): TimetableSlot[] {
  const raw = payload as { ret?: number; data?: Array<Record<string, unknown>> };
  const list = Array.isArray(raw?.data) ? raw.data : [];
  const slots: TimetableSlot[] = [];

  for (const row of list) {
    const name = stripHtml(row.kcmc);
    if (!name) continue;
    const weekday = Number(row.xingqi);
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) continue;
    const startPeriod = Number(row.djc);
    const span = Math.max(1, Number(row.djs || 1));
    if (!Number.isInteger(startPeriod) || startPeriod < 1) continue;
    const endPeriod = startPeriod + span - 1;
    const weeks = parseImnuWeeks(row.zcstr, row.zc);
    if (!weeks.length) continue;

    const teacher = stripHtml(row.tmc);
    const room = stripHtml(row.croommc);
    const campus = stripHtml(row.xqmc || row.jsxq);
    const place = room ? (campus && !room.includes(campus) ? `${campus} ${room}` : room) : campus;
    const classId = stripHtml(row.jxbid || row.pkid || row.id);
    const code = stripHtml(row.kcbh);

    slots.push({
      id: `imnu-${classId || name}-${weekday}-${startPeriod}-${endPeriod}-${weeks.join(',')}`,
      name,
      teacher,
      place,
      weekday: weekday as TimetableSlot['weekday'],
      periods: [startPeriod, endPeriod],
      weeks,
      color: '',
      source: 'school',
      ...(classId ? { classId } : {}),
      ...(code ? { code } : {}),
    });
  }
  return slots;
}

export function parseImnuGradeRows(rows: Array<Record<string, unknown>>): Grade[] {
  const mapped = rows.map(row => {
    const term = stripHtml(row.xnxq);
    const name = cleanCourseName(row.kcmc);
    const code = stripHtml(row.kcbh) || undefined;
    const rawNature = stripHtml(row.kcxz);
    const nature = KCXZ_MAP[rawNature] ?? (rawNature || '未标注');
    const credit = finite(row.xf) ?? 0;
    const scoreText = stripHtml(row.zhcj || row.tscjzwmc || '');
    const reportedPoint = finite(row.jd);
    const retake = stripHtml(row.sfbk) === '1' ? 'failed-retake' as const : null;
    return { term, name, code, nature, credit, scoreText, reportedPoint, retake };
  }).filter(item => item.name && item.term);
  return makeGrades(mapped);
}

export function parseImnuExamRows(payload: unknown, fallbackTerm: string, nowIso: string): Exam[] {
  const raw = payload as { results?: Array<Record<string, unknown>>; rows?: Array<Record<string, unknown>> };
  const rows = Array.isArray(raw?.results) ? raw.results : Array.isArray(raw?.rows) ? raw.rows : [];
  const exams: Exam[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const name = cleanCourseName(row.kcmc);
    if (!name) continue;
    const rawTime = stripHtml(row.kssj);
    const dateMatch = /(\d{4}-\d{2}-\d{2})/.exec(rawTime);
    const timeMatch = /(\d{2}:\d{2})\s*[-~至]\s*(\d{2}:\d{2})/.exec(rawTime);
    const date = dateMatch ? dateMatch[1]! : null;
    const start = date && timeMatch ? `${date}T${timeMatch[1]}:00` : null;
    const end = date && timeMatch ? `${date}T${timeMatch[2]}:00` : null;
    const place = stripHtml(row.jsmc);
    const seat = stripHtml(row.zwh) || undefined;
    const kind = stripHtml(row.ksfs || row.ksxs || row.kspcmc) || undefined;
    const term = stripHtml(row.xnxq) || fallbackTerm;
    const id = stripHtml(row.id) || `exam-${term}-${name}-${i}`;
    const base = { id, name, date, start, end, place, seat, kind, term };
    exams.push({ ...base, status: examStatus(base, nowIso) });
  }
  return exams;
}
