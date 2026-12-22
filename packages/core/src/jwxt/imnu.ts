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

export interface ImnuStudentProfile {
  studentId?: string;
  name?: string;
  college?: string;
  major?: string;
  cohort?: number;
  className?: string;
}

function cleanProfileValue(raw: unknown): string | undefined {
  const value = stripHtml(raw).replace(/^[：:]\s*/, '').trim();
  if (!value || value.length > 40 || /^[-—–/]+$/.test(value) || /^(?:请选择|全部|无|null|undefined)$/i.test(value)) {
    return undefined;
  }
  return value;
}

function parseCohortYear(raw: unknown): number | undefined {
  const m = /\b(19\d{2}|20\d{2})\b/.exec(String(raw ?? ''));
  if (!m) return undefined;
  const year = Number(m[1]);
  return year >= 1990 && year <= 2099 ? year : undefined;
}

function parseProfileObject(obj: Record<string, unknown>): ImnuStudentProfile {
  const nested = [obj.data, obj.obj, obj.result, Array.isArray(obj.results) ? obj.results[0] : undefined, Array.isArray(obj.rows) ? obj.rows[0] : undefined]
    .find(v => v && typeof v === 'object' && !Array.isArray(v)) as Record<string, unknown> | undefined;
  const src = nested ? { ...obj, ...nested } : obj;
  const studentId = cleanProfileValue(src.xh ?? src.xsxh ?? src.currentUserName);
  const name = cleanProfileValue(src.xm ?? src.xsxm ?? src.realname);
  const college = cleanProfileValue(src.yxmc ?? src.xymc ?? src.ssyxmc ?? src.skyx ?? src.xy ?? src.dwmc);
  const major = cleanProfileValue(src.zymc ?? src.zyfxmc ?? src.zy);
  const cohort = parseCohortYear(src.sznj ?? src.nj ?? src.rxnj ?? src.njmc);
  const className = cleanProfileValue(src.bjmc ?? src.xzb ?? src.bj);
  return {
    ...(studentId ? { studentId } : {}),
    ...(name ? { name } : {}),
    ...(college ? { college } : {}),
    ...(major ? { major } : {}),
    ...(cohort !== undefined ? { cohort } : {}),
    ...(className ? { className } : {}),
  };
}

function extractHtmlField(html: string, labelPattern: string, inputNames: string[]): string | undefined {
  // 1) Table cell pair: <th>专业</th><td>软件工程</td> or <td>专业名称：</td><td>软件工程</td>
  const tdRe = new RegExp(`(?:${labelPattern})\\s*[：:]?\\s*<\\/t[hd]>\\s*<td[^>]*>([\\s\\S]{1,120}?)<\\/td>`, 'i');
  const tdMatch = tdRe.exec(html);
  if (tdMatch?.[1]) {
    const val = cleanProfileValue(tdMatch[1]);
    if (val) return val;
  }
  // 2) Label/span sibling: <span>专业：</span><span>软件工程</span> or <label>专业</label><input value="软件工程">
  const sibRe = new RegExp(`(?:${labelPattern})\\s*[：:]?\\s*<\\/(?:span|label|dt|strong|b|div)>\\s*<(?:span|dd|div|p|em|strong)[^>]*>([\\s\\S]{1,120}?)<\\/`, 'i');
  const sibMatch = sibRe.exec(html);
  if (sibMatch?.[1]) {
    const val = cleanProfileValue(sibMatch[1]);
    if (val) return val;
  }
  // 3) Hidden/text input with known id/name
  for (const attr of inputNames) {
    const in1 = new RegExp(`(?:id|name)=["']${attr}["'][^>]*value=["']([^"']+)["']`, 'i').exec(html);
    const in2 = new RegExp(`value=["']([^"']+)["'][^>]*(?:id|name)=["']${attr}["']`, 'i').exec(html);
    const val = cleanProfileValue(in1?.[1] ?? in2?.[1]);
    if (val) return val;
  }
  // 4) Inline text: 专业：计算机科学与技术
  const plain = stripHtml(html);
  const inlineRe = new RegExp(`(?:${labelPattern})\\s*[：:]\\s*([^\\s,;，；|｜]{2,30})`, 'i');
  const inlineMatch = inlineRe.exec(plain);
  if (inlineMatch?.[1]) {
    const val = cleanProfileValue(inlineMatch[1]);
    if (val) return val;
  }
  return undefined;
}

export function parseImnuStudentProfile(payloadOrHtml: unknown): ImnuStudentProfile {
  if (!payloadOrHtml) return {};
  if (typeof payloadOrHtml === 'object' && !Array.isArray(payloadOrHtml)) {
    return parseProfileObject(payloadOrHtml as Record<string, unknown>);
  }
  const text = String(payloadOrHtml).trim();
  if (!text) return {};
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parseProfileObject(parsed as Record<string, unknown>);
      }
    } catch { /* fall through to HTML parsing */ }
  }
  const nameFromTitle = /学年第[123一二三]学期\s*([^\s<>"'()（）]{2,16})的课表/.exec(text)?.[1];
  const studentId = extractHtmlField(text, '学号', ['xh', 'xsxh']);
  const name = extractHtmlField(text, '姓名', ['xm', 'xsxm']) ?? cleanProfileValue(nameFromTitle);
  const college = extractHtmlField(text, '院系(?:名称)?|学院(?:名称)?|所在院系|所在学院', ['yxmc', 'xymc', 'ssyxmc']);
  const major = extractHtmlField(text, '专业(?:名称|方向)?|所在专业', ['zymc', 'zyfxmc', 'zy']);
  const rawCohort = extractHtmlField(text, '所在年级|入学年级|当前年级|年级', ['sznj', 'nj', 'rxnj']);
  const cohort = parseCohortYear(rawCohort);
  const className = extractHtmlField(text, '行政班(?:级)?|班级(?:名称)?|所在班级', ['bjmc', 'xzb']);
  return {
    ...(studentId ? { studentId } : {}),
    ...(name ? { name } : {}),
    ...(college ? { college } : {}),
    ...(major ? { major } : {}),
    ...(cohort !== undefined ? { cohort } : {}),
    ...(className ? { className } : {}),
  };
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

function sessionBlock(period: number): number {
  if (period <= 4) return 0; // 上午 1-4 节
  if (period <= 8) return 1; // 下午 5-8 节
  return 2; // 晚上 9 节及以后
}

export function parseImnuScheduleRows(payload: unknown): TimetableSlot[] {
  const raw = payload as { ret?: number; data?: Array<Record<string, unknown>> };
  const list = Array.isArray(raw?.data) ? raw.data : [];

  interface GroupedCourse {
    name: string;
    teacher: string;
    place: string;
    weekday: TimetableSlot['weekday'];
    weeks: number[];
    classId: string;
    code: string;
    periods: Set<number>;
  }

  const groups = new Map<string, GroupedCourse>();

  for (const row of list) {
    const name = stripHtml(row.kcmc);
    if (!name) continue;
    const weekday = Number(row.xingqi);
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) continue;
    // 超星教务 sdpkkbList 按单节逐行返回：djc 为节次（1-10），djs 为「第几大节」（1-5）而非持续节数。
    const period = Number(row.djc);
    if (!Number.isInteger(period) || period < 1) continue;
    const weeks = parseImnuWeeks(row.zcstr, row.zc);
    if (!weeks.length) continue;

    const teacher = stripHtml(row.tmc);
    const room = stripHtml(row.croommc);
    const campus = stripHtml(row.xqmc || row.jsxq);
    const place = room ? (campus && !room.includes(campus) ? `${campus} ${room}` : room) : campus;
    const classId = stripHtml(row.jxbid || row.pkid || row.id);
    const code = stripHtml(row.kcbh);

    const key = JSON.stringify([classId || name, name, teacher, place, weekday, weeks.join(',')]);
    let group = groups.get(key);
    if (!group) {
      group = {
        name,
        teacher,
        place,
        weekday: weekday as TimetableSlot['weekday'],
        weeks,
        classId,
        code,
        periods: new Set<number>(),
      };
      groups.set(key, group);
    }
    group.periods.add(period);
  }

  const slots: TimetableSlot[] = [];
  for (const group of groups.values()) {
    const sorted = [...group.periods].sort((a, b) => a - b);
    let runStart = sorted[0]!;
    let runEnd = runStart;

    const pushRun = (startPeriod: number, endPeriod: number) => {
      slots.push({
        id: `imnu-${group.classId || group.name}-${group.weekday}-${startPeriod}-${endPeriod}-${group.weeks.join(',')}`,
        name: group.name,
        teacher: group.teacher,
        place: group.place,
        weekday: group.weekday,
        periods: [startPeriod, endPeriod],
        weeks: group.weeks,
        color: '',
        source: 'school',
        ...(group.classId ? { classId: group.classId } : {}),
        ...(group.code ? { code: group.code } : {}),
      });
    };

    for (let i = 1; i < sorted.length; i++) {
      const next = sorted[i]!;
      if (next === runEnd + 1 && sessionBlock(next) === sessionBlock(runEnd)) {
        runEnd = next;
      } else {
        pushRun(runStart, runEnd);
        runStart = next;
        runEnd = next;
      }
    }
    pushRun(runStart, runEnd);
  }

  return slots.sort((a, b) => a.weekday - b.weekday || a.periods[0] - b.periods[0] || a.name.localeCompare(b.name));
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
