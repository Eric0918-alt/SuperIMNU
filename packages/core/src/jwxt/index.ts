import type { Calendar, Exam, Grade, ModuleId, OfficialGpa, Period, UserError } from '../api.ts';
import type { Clock, Persist, SchoolClient } from '../internal.ts';
import { NetworkError, ParseError } from '../internal.ts';
import type { ArchivedTerm, SavedState, TermSyncTimes } from '../state.ts';
import { splitSchoolSlots } from '../timetable/index.ts';
import type { TimetableAdjustment, TimetableSlot } from '../timetable/index.ts';
import { readOverlay, termOverlay } from '../timetable/overlay.ts';
import { localISO } from '../timetable/time.ts';
import { inExamTermBoundary, precedingTerm, validTerm } from './exam-boundary.ts';
import { examStatus, pendingExam } from './exam-status.ts';
import type { CompletionData, PlanData } from './plan.ts';
import { s } from './rows.ts';

export interface JwxtResult {
  schedule: { term: string; slots: TimetableSlot[] };
  grades: Grade[];
  exams: Exam[];
  calendar: Calendar;
  periods: Period[];
  officialGpa: OfficialGpa;
  completion: CompletionData;
  plan: PlanData;
  adjustments: { term: string; items: TimetableAdjustment[] };
}
export type JwxtModule = keyof JwxtResult;
export type TermSelection = { value: string; unconfirmed?: true };
type TermModule = 'schedule' | 'calendar' | 'adjustments' | 'exams';
export type TermResult<K extends TermModule> = { value: JwxtResult[K] } | { error: unknown };
type TermResponses = { [K in TermModule]: TermResult<K> | undefined } & {
  previousExams?: TermResult<'exams'> & { term: string };
};
function previousExamTerm(record: SavedState, current: string, calendar: Calendar | null | undefined, at: string): string | undefined {
  const previous = precedingTerm(current);
  if (!previous) return;
  const oldExams = previous === record.term ? record.exams : record.history?.[previous]?.exams ?? [];
  const day = at.slice(0, 10);
  const knownTerm = record.examTerm ?? record.term;
  if (inExamTermBoundary(current, day, calendar?.termStart, knownTerm) ||
      oldExams.some(exam => pendingExam(examStatus(exam, at), exam.date, day))) return previous;
}

export function saveTermHistory(record: SavedState, term: string, updates: ArchivedTerm, syncedAt: TermSyncTimes) {
  const previous = record.history?.[term];
  record.history = { ...record.history, [term]: { ...previous, ...updates, syncedAt: { ...previous?.syncedAt, ...syncedAt } } };
}

export function applyTermData(record: SavedState, updates: ArchivedTerm) {
  const { term } = record;
  if (updates.schedule?.term === term) {
    record.schoolSlots = updates.schedule.slots;
    if (term && termOverlay(record.overlay, '').length) record.overlay = readOverlay(JSON.stringify(record.overlay), term);
  }
  if (updates.calendar?.termId === term) record.schoolCalendar = updates.calendar;
  if (updates.adjustments?.term === term) record.adjustments = updates.adjustments;
  if (updates.exams) record.exams = updates.exams;
}

function switchTerm(record: SavedState, term: string) {
  const archived = record.history?.[term];
  if (record.term) saveTermHistory(record, record.term, {
    ...((record.termSyncedAt?.schedule || record.schoolSlots.length) && { schedule: { term: record.term, slots: record.schoolSlots } }),
    ...(record.schoolCalendar && { calendar: record.schoolCalendar }),
    ...(record.adjustments.term === record.term && { adjustments: record.adjustments }),
    ...((record.termSyncedAt?.exams || record.exams.length) && { exams: record.exams }),
  }, record.termSyncedAt ?? {});
  const { '': unassigned, ...dates } = record.termStarts;
  if (unassigned !== undefined) record.termStarts = { [term]: unassigned, ...dates };
  if (record.edited?.includes('overlay:')) record.edited = record.edited.map(key => key === 'overlay:' ? 'overlay:' + term : key);
  record.term = term;
  record.schoolSlots = archived?.schedule?.slots ?? [];
  record.schoolCalendar = archived?.calendar ?? null;
  record.adjustments = archived?.adjustments ?? { term: '', items: [] };
  record.exams = archived?.exams ?? [];
  record.termSyncedAt = archived?.syncedAt ?? {};
  if (record.examTerm === term) record.examTerm = undefined;
  for (const key of ['schedule', 'calendar', 'adjustments', 'exams'] as const) {
    if (key === 'exams' && record.examTerm) continue;
    const at = record.termSyncedAt[key];
    record.sync[key] = { status: at ? 'ok' : 'stale', at: at ?? null };
  }
}

export function applyTermSync(record: SavedState, term: TermSelection | { error: unknown }, responses: TermResponses, at: string,
  examsOnly: boolean, archiveOnly: boolean, coversToday: () => boolean, errorFor: (error: unknown) => UserError): boolean {
  const { schedule, calendar, adjustments, exams, previousExams } = responses;
  const entries = [['schedule', schedule], ['calendar', calendar], ['adjustments', adjustments], ['exams', exams]] as const;
  const responseTerm = (value: JwxtResult[TermModule]) => 'termId' in value ? value.termId
    : 'term' in value ? value.term : 'value' in term ? term.value : '';
  const archive = (target: string) => {
    const updates: ArchivedTerm = {}, syncedAt: TermSyncTimes = {};
    for (const [key, response] of entries) {
      if (!response || 'error' in response || responseTerm(response.value) !== target) continue;
      Object.assign(updates, { [key]: response.value });
      if ('value' in term && !term.unconfirmed) syncedAt[key] = at;
    }
    if (Object.keys(updates).length) saveTermHistory(record, target, updates, syncedAt);
  };
  if (archiveOnly && 'value' in term) {
    archive(term.value);
    return false;
  }

  record.sync = { ...record.sync };
  const receivedTerm = 'value' in term && entries.some(([, response]) => response && 'value' in response) ? term.value : '';
  const unconfirmed = 'unconfirmed' in term && term.unconfirmed;
  const confirmedSchedule = schedule && 'value' in schedule && schedule.value.term === receivedTerm && !unconfirmed;
  const maySwitch = !examsOnly && (confirmedSchedule || !record.term || !schedule && !coversToday());
  const currentTerm = maySwitch && receivedTerm ? receivedTerm : record.term;
  if (receivedTerm && currentTerm !== receivedTerm) archive(receivedTerm);
  if (record.term !== currentTerm) switchTerm(record, currentTerm);

  record.termSyncedAt = { ...record.termSyncedAt };
  for (const [key, response] of entries) {
    if (!response) continue;
    // A calendar read to check the exam boundary can populate the archive without changing the timetable's sync status.
    if (examsOnly && key === 'calendar' && ('error' in response || response.value.termId !== currentTerm)) continue;
    if ('error' in response) {
      record.sync[key] = { status: 'error', at, error: errorFor(response.error) };
    } else {
      const actual = responseTerm(response.value);
      const confirmed = !unconfirmed && (actual === currentTerm || key === 'exams');
      if (confirmed && actual === currentTerm) record.termSyncedAt[key] = at;
      if (confirmed && key === 'exams') record.examTerm = actual === currentTerm ? undefined : actual;
      record.sync[key] = { status: confirmed ? 'ok' : 'stale', at,
        ...(unconfirmed && { error: { code: 'school-down', message: '当前学期未确认，已按上次学期刷新' } }) };
    }
  }
  applyTermData(record, {
    ...(schedule && 'value' in schedule && { schedule: schedule.value }),
    ...(calendar && 'value' in calendar && { calendar: calendar.value }),
    ...(adjustments && 'value' in adjustments && { adjustments: adjustments.value }),
    ...(exams && 'value' in exams && receivedTerm === currentTerm && { exams: exams.value }),
  });
  if (previousExams) {
    const { term: previous } = previousExams;
    if ('value' in previousExams) {
      if (record.term === previous) {
        record.exams = previousExams.value;
        record.termSyncedAt.exams = at;
      } else saveTermHistory(record, previous, { exams: previousExams.value }, { exams: at });
    } else if (exams && 'value' in exams) {
      const error = errorFor(previousExams.error);
      record.sync.exams = { status: 'error', at, error: { ...error, message: '上学期考试更新失败：' + error.message } };
    }
  }
  return true;
}

import { IEDU_ORIGIN, PORTAL } from '../net/sites.ts';
import {
  parseImnuCalendarAndPeriods,
  parseImnuExamRows,
  parseImnuGradeRows,
  parseImnuScheduleHtmlParams,
  parseImnuScheduleRows,
  parseImnuStudentProfile,
  type ImnuStudentProfile,
} from './imnu.ts';
import { IMNU_ACADEMIC, parseImnuCompletion, parseImnuOfficialGpa, parseImnuPlan, parseImnuXhid } from './imnu-academic.ts';

export function createJwxtBatch(client: SchoolClient, _persist: Persist, clock: Clock, cached: { term?: string; requestedTerm?: string; grades?: Grade[]; studentId?: string; shareTerm?: (fetch: () => Promise<TermSelection>) => Promise<TermSelection> } = {}) {
  const calls: Partial<Record<ModuleId, number>> = {};
  const now = () => localISO(clock.now());
  const ajaxHeaders = {
    Accept: 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest',
    Referer: PORTAL,
  };
  let student: ImnuStudentProfile = { studentId: cached.studentId };
  function mergeStudent(profile: ImnuStudentProfile) {
    student = {
      ...student,
      ...(profile.studentId ? { studentId: profile.studentId } : {}),
      ...(profile.name ? { name: profile.name } : {}),
      ...(profile.college ? { college: profile.college } : {}),
      ...(profile.major ? { major: profile.major } : {}),
      ...(profile.cohort !== undefined ? { cohort: profile.cohort } : {}),
      ...(profile.className ? { className: profile.className } : {}),
    };
  }

  let profileRequest: Promise<void> | undefined;
  function loadProfile(owner: ModuleId): Promise<void> {
    if (student.major && student.cohort !== undefined) return Promise.resolve();
    return profileRequest ??= (async () => {
      const endpoints = ['/admin/xsd/xsjbxx/xskp', '/admin/xsd/xsdcjcx/qbcjcx'];
      for (const path of endpoints) {
        if (student.major && student.cohort !== undefined) break;
        try {
          calls[owner] = (calls[owner] ?? 0) + 1;
          const res = await client.request('GET', IEDU_ORIGIN + path, {
            headers: { Accept: 'text/html,application/json,*/*;q=0.8', Referer: PORTAL },
            site: 'jwxt',
          });
          mergeStudent(parseImnuStudentProfile(res.text()));
        } catch {
          // 学籍辅助采集失败不阻塞课表与成绩主同步流程
        }
      }
    })();
  }

  async function getJson<T>(owner: ModuleId, pathWithQuery: string): Promise<T> {
    calls[owner] = (calls[owner] ?? 0) + 1;
    const res = await client.request('GET', IEDU_ORIGIN + pathWithQuery, { headers: ajaxHeaders, site: 'jwxt' });
    return JSON.parse(res.text()) as T;
  }

  async function postFormJson<T>(owner: ModuleId, pathWithQuery: string, form: Record<string, string | number>): Promise<T> {
    calls[owner] = (calls[owner] ?? 0) + 1;
    const res = await client.request('POST', IEDU_ORIGIN + pathWithQuery, { headers: ajaxHeaders, form, site: 'jwxt', idempotent: true });
    return JSON.parse(res.text()) as T;
  }

  let termRequest: Promise<TermSelection> | undefined;
  function term(owner: ModuleId): Promise<TermSelection> {
    if (cached.requestedTerm) return Promise.resolve({ value: cached.requestedTerm });
    const read = async (): Promise<TermSelection> => {
      const value = cached.term ?? '';
      const backup = validTerm(value) ? { value, unconfirmed: true as const } : undefined;
      try {
        const res = await getJson<{ ret?: number; data?: { xnxqh?: string; currentUserName?: string } }>(
          owner,
          '/admin/api/jcsj/xnxq/getCurrentXnxq',
        );
        if (res?.data?.currentUserName) student = { ...student, studentId: String(res.data.currentUserName).trim() };
        const reported = s(res?.data?.xnxqh);
        if (validTerm(reported)) return { value: reported };
        if (backup) return backup;
        throw new ParseError('calendar', '教务未返回当前学期');
      } catch (error) {
        if (backup && error instanceof NetworkError && ['timeout', 'offline', 'dns', 'tls'].includes(error.kind)) return backup;
        throw error;
      }
    };
    return termRequest ??= cached.shareTerm ? cached.shareTerm(read) : read();
  }

  const calCache = new Map<string, Promise<{ calendar: Calendar; periods: Period[] }>>();
  function loadCalAndPeriods(owner: ModuleId, xnxq: string) {
    let task = calCache.get(xnxq);
    if (!task) {
      task = getJson<unknown>(owner, `/admin/api/getZclistByXnxq?xnxq=${encodeURIComponent(xnxq)}&role=&userId=&xqid=2`)
        .then(payload => parseImnuCalendarAndPeriods(payload, xnxq));
      calCache.set(xnxq, task);
    }
    return task;
  }

  let gradeRequest: Promise<Grade[]> | undefined;
  function grades(): Promise<Grade[]> {
    return gradeRequest ??= (async () => {
      const pageSize = 200;
      const all: Array<Record<string, unknown>> = [];
      let page = 1;
      let totalPages = 1;
      do {
        const res = await postFormJson<{
          ret?: number;
          totalPages?: number;
          results?: Array<Record<string, unknown>>;
        }>('grades', '/admin/xsd/xsdcjcx/xsdQueryXscjList?fxbz=0&gridtype=jqgrid', {
          queryFields: 'id,xnxq,kcmc,xf,kcxz,kclx,ksxs,kcgs,xdxz,kclb,zhcj,jd,hdxf,tscjzwmc,sfbk,kcsx,fxcj,kkyxmc,',
          _search: 'false',
          'page.size': pageSize,
          'page.pn': page,
          sort: 'xnxq desc,id',
          order: 'desc',
          startXnxq: '001',
          endXnxq: '001',
        });
        const rows = Array.isArray(res?.results) ? res.results : [];
        all.push(...rows);
        totalPages = Number(res?.totalPages || 1);
        page++;
      } while (page <= totalPages && page <= 20);
      await loadProfile('grades');
      return parseImnuGradeRows(all);
    })();
  }

  async function examsForTerm(xnxq: string): Promise<Exam[]> {
    const res = await postFormJson<unknown>('exams', '/admin/xsd/kwglXsdKscx/ajaxXsksList?gridtype=jqgrid', {
      queryFields: 'id,kspcmc,xh,xm,kcmc,kssj,jsmc,ksfs,ksxs,zwh,bkcs,bz,rwbz,',
      _search: 'false',
      'page.size': 100,
      'page.pn': 1,
      sort: 'bjdm asc,zwh asc,id',
      order: 'asc',
      xnxq,
      pcid: '',
      'query.xnxq||': xnxq,
      'query.pcid||': '',
    });
    return parseImnuExamRows(res, xnxq, now());
  }

  let xhidValue = '';
  let xhidRequest: Promise<string> | undefined;
  function loadXhid(owner: ModuleId): Promise<string> {
    if (xhidValue) return Promise.resolve(xhidValue);
    return xhidRequest ??= (async () => {
      calls[owner] = (calls[owner] ?? 0) + 1;
      const htmlRes = await client.request('GET', IEDU_ORIGIN + IMNU_ACADEMIC.entry, {
        headers: { Accept: 'text/html,*/*;q=0.8', Referer: PORTAL },
        site: 'jwxt',
      });
      const id = parseImnuXhid(htmlRes.text());
      if (!id) throw new ParseError(owner, '未能从教务学业进程页获取学生标识（xhid）');
      xhidValue = id;
      return id;
    })().catch(error => {
      xhidRequest = undefined;
      throw error;
    });
  }

  let academicRequest: Promise<{ summary: unknown; tree: unknown }> | undefined;
  function loadAcademic(owner: ModuleId): Promise<{ summary: unknown; tree: unknown }> {
    return academicRequest ??= (async () => {
      const xhid = await loadXhid(owner);
      const [summary, tree, profileRes] = await Promise.all([
        getJson<unknown>(owner, IMNU_ACADEMIC.summary(xhid)),
        getJson<unknown>(owner, IMNU_ACADEMIC.tree(xhid)),
        getJson<unknown>(owner, IMNU_ACADEMIC.profile(xhid)).catch(() => null),
      ]);
      if (profileRes) mergeStudent(parseImnuStudentProfile(profileRes));
      return { summary, tree };
    })().catch(error => {
      academicRequest = undefined;
      throw error;
    });
  }

  const fetch: { [K in JwxtModule]: () => Promise<JwxtResult[K]> } = {
    async schedule() {
      const { value: xnxq } = await term('schedule');
      calls.schedule = (calls.schedule ?? 0) + 1;
      const htmlRes = await client.request(
        'GET',
        `${IEDU_ORIGIN}/admin/xsd/pkgl/xskb/queryKbForXsd?xnxq=${encodeURIComponent(xnxq)}`,
        { headers: { Accept: 'text/html,*/*;q=0.8', Referer: PORTAL }, site: 'jwxt' },
      );
      const html = htmlRes.text();
      mergeStudent(parseImnuStudentProfile(html));
      const { xhid, xqdm, studentName } = parseImnuScheduleHtmlParams(html);
      if (studentName) mergeStudent({ name: studentName });
      if (!xhid) throw new ParseError('schedule', '未能从教务课表页获取学生标识（xhid）');
      xhidValue = xhid;
      const data = await getJson<unknown>(
        'schedule',
        `/admin/xsd/pkgl/xskb/sdpkkbList?xnxq=${encodeURIComponent(xnxq)}&xhid=${encodeURIComponent(xhid)}&xqdm=${encodeURIComponent(xqdm)}&zdzc=&zxzc=&xskbxslx=0`,
      );
      return { term: xnxq, slots: splitSchoolSlots(parseImnuScheduleRows(data)) };
    },
    grades,
    async exams() {
      const { value: xnxq } = await term('exams');
      return examsForTerm(xnxq);
    },
    async calendar() {
      const { value: xnxq } = await term('calendar');
      return (await loadCalAndPeriods('calendar', xnxq)).calendar;
    },
    async periods() {
      const { value: xnxq } = await term('periods');
      const { periods } = await loadCalAndPeriods('periods', xnxq);
      if (!periods.length) throw new ParseError('periods', '节次时间为空或格式无法识别');
      return periods;
    },
    async officialGpa() {
      const { summary } = await loadAcademic('officialGpa');
      return parseImnuOfficialGpa(summary, now());
    },
    async completion() {
      const { summary, tree } = await loadAcademic('completion');
      return parseImnuCompletion(summary, tree, now(), student);
    },
    async plan() {
      const { tree } = await loadAcademic('plan');
      return parseImnuPlan(tree, now());
    },
    async adjustments() {
      const { value: xnxq } = await term('adjustments');
      return { term: xnxq, items: [] };
    },
  };

  async function fetchTermModules(requested: readonly TermModule[], selection: TermSelection | { error: unknown },
    pending: Map<string, Promise<TermResult<TermModule>>>, state: () => SavedState | undefined): Promise<TermResponses> {
    function loadTerm<K extends TermModule>(target: string, key: K, read: () => Promise<JwxtResult[K]>): Promise<TermResult<K>> {
      const id = JSON.stringify([target, key]);
      const waiting = pending.get(id);
      if (waiting) return waiting as Promise<TermResult<K>>;
      const task = read().then(value => ({ value }), (error: unknown) => ({ error }))
        .finally(() => { if (pending.get(id) === task) pending.delete(id); });
      pending.set(id, task);
      return task;
    }
    function load<K extends TermModule>(key: K): Promise<TermResult<K> | undefined> {
      if (!requested.includes(key)) return Promise.resolve(undefined);
      if ('error' in selection) return Promise.resolve({ error: selection.error });
      return loadTerm(selection.value, key, fetch[key]);
    }
    const checkPrevious = requested.includes('exams') && 'value' in selection && !selection.unconfirmed;
    const record = checkPrevious ? state() : undefined;
    const cachedCalendar = checkPrevious && record
      ? selection.value === record.term ? record.schoolCalendar : record.history?.[selection.value]?.calendar
      : undefined;
    const calendarTask = checkPrevious && record && !cachedCalendar?.termStart && !requested.includes('calendar')
      ? loadTerm(selection.value, 'calendar', fetch.calendar) : load('calendar');
    const previousTask = checkPrevious
      ? calendarTask.then(async result => {
        const record = state();
        if (!record) return;
        const calendar = result && 'value' in result ? result.value : cachedCalendar;
        const previous = previousExamTerm(record, selection.value, calendar, now());
        if (previous) return { ...await loadTerm(previous, 'exams', () => examsForTerm(previous)), term: previous };
      }) : undefined;
    const [schedule, calendar, adjustments, exams, previousExams] = await Promise.all([
      load('schedule'), calendarTask, load('adjustments'), load('exams'), previousTask,
    ]);
    return { schedule, calendar, adjustments, exams, previousExams };
  }
  return { fetch, term, fetchTermModules, calls, student: () => student };
}
