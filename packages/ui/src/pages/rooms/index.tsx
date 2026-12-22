// 空教室：双模式时间选择（按日期自动换算周次 / 按周次+星期多选）、1–10 节多选、校区自动过滤楼宇（收藏置顶、隐藏非自习场地）、
// 最少座位与排除专用教室；结果区即时搜索/类型快筛；楼宇当日 1–10 节完整占用矩阵（双入口直达、切日期/切楼宇、表内筛选与焦点卡）。
import { useEffect, useMemo, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { Room, RoomDay, RoomMeta } from '../../types.ts';
import { state, ctx, today, clock, loginDone, onScopeChange } from '../../app/context.ts';
import { push, intent, dispatch } from '../../app/nav.ts';
import { registerKeys } from '../../app/keys.ts';
import { toast } from '../../app/toast.ts';
import { shMinutes, addDays } from '../../app/time.ts';
import type { PageProps } from '../../app/tabs.tsx';
import { PageHeader, IconButton, Button, Card, ListGroup, ListRow, EmptyState, Skeleton, Banner, Icon, Segmented, Switch, TextField, openSheet, openMenu } from '../../components/index.ts';
import { adoptCss } from '../login/css.ts';
import { classify, type Friendly } from '../login/errors.ts';
import sharedCss from '../login/shared.css' with { type: 'text' };
import css from './rooms.css' with { type: 'text' };
import {
  WEEKDAYS,
  buildingsOf,
  dateText,
  dateWeekInfo,
  dayRows,
  defaultPeriods,
  filterRooms,
  freeText,
  groupRooms,
  periodsOf,
  periodsText,
  presets,
  roomTypesIn,
  toggleFav,
  weekdaysText,
  weeksText,
  type RoomSort,
} from './logic.ts';

adoptCss('pages-b', sharedCss as string);
adoptCss('rooms', css as string);

const IMNU_ROOMS_WEB_URL = 'https://jwxt.imnu.edu.cn/admin/xsd/pkgl/kjscx/kjscx';

// ---------- 页面级状态（切 tab 不丢） ----------
type TimeMode = 'date' | 'week';
interface Form {
  mode: TimeMode;
  date: string;
  weeks: number[];
  weekdays: number[];
  periods: number[];
  campusId: string;
  buildingIds: string[];
  minSeats: number;
  excludeSpecial: boolean;
}
const PREF_KEY = 'ui_rooms_form'; // host.prefs：校区、楼宇、座位、排除专用（不记日期/节次）
const SEATS = [0, 50, 100, 150, 200];
const form = signal<Form | null>(null);
const meta = signal<RoomMeta | null>(null);
const metaErr = signal<Friendly | null>(null);
const busy = signal(false);
const result = signal<{ rooms: Room[]; form: Form } | null>(null);
const queryErr = signal<Friendly | null>(null);
const sortBy = signal<RoomSort>('building');
const resultKeyword = signal('');
const resultType = signal('');
/** 用户是否手动改过节次：没改过时，节次随当前时刻滚动到「下一节」；改过就不再覆盖。 */
let periodsTouched = false;
/** 最近查到的教室（id → Room），供全天视图兜底取名称。 */
const known = new Map<string, Room>();
let seq = 0;

const fail = (e: unknown) => { toast(classify(e).text, { kind: 'error' }); };
const openLogin = (o?: { reason?: 'expired' }) => import('../login/index.tsx').then(m => m.openLogin(o)).catch(fail);

// 换档案（退出登录、换账号、进出演示）→ 清空旧元数据与查询结果，关掉原档案的全天占用页
onScopeChange(profile => {
  if (!profile) return;
  meta.value = null;
  metaErr.value = null;
  result.value = null;
  queryErr.value = null;
  resultKeyword.value = '';
  resultType.value = '';
  known.clear();
  dispatch({ type: 'root', tab: 'rooms' });
});

function currentPeriods(): number[] {
  return periodsOf(state.value.periods, meta.value?.periods);
}

let metaSeq = 0;
async function loadMeta() {
  const id = ++metaSeq;
  metaErr.value = null;
  try {
    const m = await ctx.app.rooms.meta();
    if (id !== metaSeq) return;
    meta.value = m;
    const f = form.value;
    const allPeriods = periodsOf(state.value.periods, m.periods);
    const allowed = new Set(allPeriods);
    if (f) {
      const patch: Partial<Form> = {};
      if (!m.campuses.some(c => c.id === f.campusId)) {
        // 默认优先选盛乐校区（如存在），否则第一项
        const preferred = m.campuses.find(c => c.name.includes('盛乐')) ?? m.campuses[0];
        patch.campusId = preferred?.id ?? '';
        patch.buildingIds = [];
      } else if (f.buildingIds.length) {
        const validIds = new Set(m.buildings.filter(b => b.campusId === f.campusId).map(b => b.id));
        const kept = f.buildingIds.filter(x => validIds.has(x)).slice(0, 1);
        if (kept.length !== f.buildingIds.length) patch.buildingIds = kept;
      }
      const keptPeriods = f.periods.filter(p => allowed.has(p));
      if (!keptPeriods.length) patch.periods = defaultPeriods(state.value.periods, shMinutes(clock.value), f.date === today.value, allPeriods);
      else if (keptPeriods.length !== f.periods.length) patch.periods = keptPeriods;
      if (Object.keys(patch).length) form.value = { ...f, ...patch };
    }
  } catch (e) { if (id === metaSeq) metaErr.value = classify(e); }
}

async function initForm() {
  const day = today.value;
  let saved: Partial<Form> = {};
  try { const v = await ctx.host.prefs.get(PREF_KEY); if (v && typeof v === 'object') saved = v as Partial<Form>; } catch { /* 读不到就用默认 */ }
  if (form.value) return;
  const allPeriods = currentPeriods();
  const dw = dateWeekInfo(day, state.value.calendar, meta.value?.weeks ?? 20);
  const initWeek = dw.inTerm && dw.week ? dw.week : 1;
  form.value = {
    mode: 'date',
    date: day,
    weeks: [initWeek],
    weekdays: [dw.weekday],
    periods: defaultPeriods(state.value.periods, shMinutes(clock.value), true, allPeriods),
    campusId: typeof saved.campusId === 'string' ? saved.campusId : '',
    buildingIds: Array.isArray(saved.buildingIds) ? saved.buildingIds.filter(x => typeof x === 'string').slice(0, 1) : [],
    minSeats: typeof saved.minSeats === 'number' && SEATS.includes(saved.minSeats) ? saved.minSeats : 0,
    excludeSpecial: typeof saved.excludeSpecial === 'boolean' ? saved.excludeSpecial : true,
  };
}

function update(p: Partial<Form>) {
  const f = form.value;
  if (!f) return;
  if ('periods' in p) periodsTouched = true;
  const next = { ...f, ...p };
  // 开启「排除专用教室」时自动去掉被隐藏的非自习楼宇，避免提交到不可见条件
  if (p.excludeSpecial && meta.value) {
    const visible = new Set(buildingsOf(meta.value, next.campusId, state.value.prefs.roomFavorites, true).map(b => b.id));
    next.buildingIds = next.buildingIds.filter(id => visible.has(id));
  }
  form.value = next;
  if ('campusId' in p || 'buildingIds' in p || 'minSeats' in p || 'excludeSpecial' in p) {
    const { campusId, buildingIds, minSeats, excludeSpecial } = next;
    void ctx.host.prefs.set(PREF_KEY, { campusId, buildingIds, minSeats, excludeSpecial }).catch(() => {});
  }
}

function switchToWeekMode() {
  const f = form.value;
  if (!f) return;
  const dw = dateWeekInfo(f.date, state.value.calendar, meta.value?.weeks ?? 20);
  const maxW = dw.maxWeeks;
  const defaultWeek = dw.inTerm && dw.week ? dw.week : (meta.value?.availableWeeks?.[0] ?? Math.min(maxW, 1));
  update({
    mode: 'week',
    weeks: f.weeks.length ? f.weeks : [defaultWeek],
    weekdays: f.weekdays.length ? f.weekdays : [dw.weekday],
  });
}

/** 跨过午夜或「下一节」推进时自动滚动表单日期与未手动改过的节次。 */
export function rollForm(day: string, nowMin: number) {
  const f = form.value;
  if (!f) return;
  const patch: Partial<Form> = {};
  const allPeriods = currentPeriods();
  if (f.date < day) patch.date = day;
  if (!periodsTouched && (patch.date ?? f.date) === day) {
    const p = defaultPeriods(state.value.periods, nowMin, true, allPeriods);
    if (p.join() !== f.periods.join()) patch.periods = p;
  }
  if (Object.keys(patch).length) form.value = { ...f, ...patch };
}

export async function searchRooms() {
  const f = form.value, st = state.value;
  if (!f || busy.value || (!st.account && !st.demo)) return;
  if (!f.periods.length) { toast('请至少选择一节'); return; }
  if (!f.campusId) { toast('请选择校区'); return; }

  const sortedPeriods = [...new Set(f.periods)].sort((a, b) => a - b);
  const periodTuple: [number, number] = [sortedPeriods[0]!, sortedPeriods[sortedPeriods.length - 1]!];
  const base = {
    campusId: f.campusId,
    periods: periodTuple,
    periodList: sortedPeriods,
    ...(f.buildingIds.length ? { buildingIds: f.buildingIds } : {}),
    ...(f.minSeats ? { minSeats: f.minSeats } : {}),
    excludeSpecial: f.excludeSpecial,
  };

  let query;
  if (f.mode === 'week') {
    if (!f.weeks.length) { toast('请至少选择一个教学周'); return; }
    if (!f.weekdays.length) { toast('请至少选择一个星期'); return; }
    query = { ...base, weeks: [...f.weeks].sort((a, b) => a - b), weekdays: [...f.weekdays].sort((a, b) => a - b) };
  } else {
    const day = today.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) { update({ date: day }); toast('请选择有效日期，已重置为今天'); return; }
    const dw = dateWeekInfo(f.date, st.calendar, meta.value?.weeks ?? 20);
    if (dw.termStart && !dw.inTerm) {
      toast(`该日期不在当前学期第 1–${dw.maxWeeks} 周内，请改选学期内日期或切到「按周次 · 星期」`, { kind: 'error' });
      return;
    }
    query = { ...base, date: f.date };
  }

  const id = ++seq;
  busy.value = true;
  queryErr.value = null;
  try {
    const rooms = await ctx.app.rooms.query(query);
    if (id !== seq) return;
    for (const r of rooms) known.set(r.id, r);
    resultKeyword.value = '';
    resultType.value = '';
    result.value = { rooms, form: { ...f, periods: sortedPeriods } };
  } catch (e) {
    if (id !== seq) return;
    result.value = null;
    queryErr.value = classify(e);
  } finally {
    if (id === seq) busy.value = false;
  }
}

/** 计算直接打开「楼宇当日占用」时的有效日期（若当前在按周次模式则取选中首个周次+星期对应的日期）。 */
function dayTargetDate(f: Form): string {
  const cal = state.value.calendar;
  if (f.mode === 'week' && cal?.termStart && f.weeks.length && f.weekdays.length) {
    const w = Math.min(...f.weeks);
    const d = Math.min(...f.weekdays);
    return addDays(cal.termStart, (w - 1) * 7 + (d - 1));
  }
  return f.date;
}

// ---------- 表单组件 ----------
function PeriodPicker({ f, allPeriods }: { f: Form; allPeriods: number[] }) {
  const ps = state.value.periods;
  const start = useMemo(() => new Map(ps.map(p => [p.n, p.start])), [ps]);
  const pre = useMemo(() => presets(ps, allPeriods), [ps, allPeriods]);
  const sel = new Set(f.periods);
  const maxP = allPeriods[allPeriods.length - 1] ?? 10;
  const toggle = (n: number) => update({ periods: sel.has(n) ? f.periods.filter(x => x !== n) : [...f.periods, n].sort((a, b) => a - b) });
  return (
    <fieldset>
      <legend>
        <span class="rooms-legend-main">
          <span>节次</span>
          <span class="note" aria-live="polite">{periodsText(f.periods, maxP) || '未选择'}</span>
        </span>
        <span class="chips ppresets" role="group" aria-label="快速选择">
          {pre.map(p => {
            const on = p.periods.length === f.periods.length && p.periods.every(n => sel.has(n));
            return <button key={p.id} type="button" class="chip" aria-pressed={on ? 'true' : 'false'} onClick={() => update({ periods: on ? [] : [...p.periods] })}>{p.label}</button>;
          })}
        </span>
      </legend>
      <div class={'pgrid' + (allPeriods.length <= 10 ? ' pgrid-10' : '')} role="group" aria-label="节次，可多选">
        {allPeriods.map(n => (
          <button key={n} type="button" class="pcell" aria-pressed={sel.has(n) ? 'true' : 'false'} aria-label={`第 ${n} 节${start.get(n) ? ' ' + start.get(n) : ''}`} onClick={() => toggle(n)}>
            <b>{n}</b>{start.get(n) && <small>{start.get(n)}</small>}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function openFavorites(m: RoomMeta, campusId: string) {
  openSheet({ title: '收藏楼宇', content: () => <FavSheet m={m} campusId={campusId} /> });
}
function FavSheet({ m, campusId }: { m: RoomMeta; campusId: string }) {
  const favs = state.value.prefs.roomFavorites;
  const [all, setAll] = useState(false);
  const list = (all ? m.buildings : m.buildings.filter(b => b.campusId === campusId))
    .filter(b => !b.special || favs.includes(b.id));
  const campusName = (id: string) => m.campuses.find(c => c.id === id)?.name ?? '';
  return (
    <div class="stack">
      <p class="note">收藏的楼宇会排在列表和结果最前。</p>
      <Segmented label="范围" size="sm" value={all ? 'all' : 'campus'} onChange={v => setAll(v === 'all')} options={[{ value: 'campus', label: '当前校区' }, { value: 'all', label: '全部校区' }]} />
      <div class="list fav-list">
        {list.map(b => (
          <div key={b.id} class="fav-row">
            <label class="t-body" for={'fav-' + b.id}>{b.name}{all && <span class="note"> · {campusName(b.campusId)}</span>}</label>
            <Switch id={'fav-' + b.id} label={'收藏 ' + b.name} checked={favs.includes(b.id)} onChange={() => {
              const current = state.value.prefs.roomFavorites;
              const save = ctx.app.rooms.setFavorite ? ctx.app.rooms.setFavorite(b.id, !current.includes(b.id)) :
                ctx.app.settings.set('roomFavorites', toggleFav(current, b.id));
              void save.catch(fail);
            }} />
          </div>
        ))}
      </div>
    </div>
  );
}

function QueryForm({ f, m }: { f: Form; m: RoomMeta }) {
  const st = state.value;
  const favs = st.prefs.roomFavorites;
  const day = today.value;
  const allPeriods = useMemo(() => periodsOf(st.periods, m.periods), [st.periods, m.periods]);
  const bs = buildingsOf(m, f.campusId, favs, f.excludeSpecial);
  const selB = new Set(f.buildingIds);
  const dates = [0, 1, 2].map(i => addDays(day, i));
  const dw = dateWeekInfo(f.date, st.calendar, m.weeks ?? 20);
  const todayDw = dateWeekInfo(day, st.calendar, m.weeks ?? 20);
  const totalWeeks = dw.maxWeeks;
  const weekNums = useMemo(() => Array.from({ length: totalWeeks }, (_, i) => i + 1), [totalWeeks]);
  const selWeeks = new Set(f.weeks);
  const selDays = new Set(f.weekdays);
  const singleBuilding = f.buildingIds.length === 1 ? m.buildings.find(b => b.id === f.buildingIds[0]) : undefined;

  return (
    <form class="rooms-form" noValidate onSubmit={e => { e.preventDefault(); void searchRooms(); }} aria-label="空教室查询条件">
      <div class="rooms-head-row">
        <div class="rooms-mode">
          <Segmented
            label="时间查询方式"
            size="sm"
            value={f.mode}
            onChange={v => { if (v === 'week') switchToWeekMode(); else update({ mode: 'date' }); }}
            options={[{ value: 'date', label: '按日期' }, { value: 'week', label: '按周次 · 星期' }]}
          />
        </div>
        {f.mode === 'date' && (
          <div class="rooms-date">
            <div class="chips" role="radiogroup" aria-label="日期">
              {dates.map((d, i) => (
                <button key={d} type="button" role="radio" class="chip" aria-checked={f.date === d ? 'true' : 'false'} onClick={() => update({ date: d })}>
                  {['今天', '明天', '后天'][i]}
                </button>
              ))}
            </div>
            <TextField
              id="rooms-date"
              label="其他日期"
              hideLabel
              type="date"
              value={f.date}
              min={dw.termStart ?? day}
              max={dw.termEnd ?? addDays(day, 180)}
              onInput={v => { if (/^\d{4}-\d\d-\d\d$/.test(v)) update({ date: v }); }}
            />
            <span class="note rooms-date-note">{dateText(f.date, day, dw.inTerm ? dw.week : null)}</span>
          </div>
        )}
      </div>

      {f.mode === 'date' && !dw.inTerm && (
        <div class="rooms-term-tip">
          <Banner
            kind="info"
            title={dw.termStart ? `当前日期不在本学期第 1–${dw.maxWeeks} 周内` : '尚未同步本学期校历'}
            action={{ label: '按周次查询', run: switchToWeekMode }}
          >
            {dw.termStart
              ? `教务系统仅支持查询当前学期（${dw.termStart} 至 ${dw.termEnd}）的空教室。`
              : '同步课表获取校历后可按日期自动换算，或直接切到「按周次 · 星期」模式查询。'}
          </Banner>
        </div>
      )}

      {f.mode === 'week' && (
        <div class="rooms-week-stack">
          <fieldset>
            <legend>
              <span>教学周</span>
              <span class="note" aria-live="polite">{weeksText(f.weeks) || '未选择'}</span>
            </legend>
            <div class="wgrid" role="group" aria-label="教学周，可多选">
              {weekNums.map(w => {
                const isNow = todayDw.inTerm && todayDw.week === w;
                return (
                  <button
                    key={w}
                    type="button"
                    class={'wcell' + (isNow ? ' current' : '')}
                    aria-pressed={selWeeks.has(w) ? 'true' : 'false'}
                    title={isNow ? `第 ${w} 周（本周）` : `第 ${w} 周`}
                    onClick={() => update({ weeks: selWeeks.has(w) ? f.weeks.filter(x => x !== w) : [...f.weeks, w].sort((a, b) => a - b) })}
                  >
                    {w}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <fieldset>
            <legend>
              <span>星期</span>
              <span class="note" aria-live="polite">{weekdaysText(f.weekdays) || '未选择'}</span>
            </legend>
            <div class="chips" role="group" aria-label="星期，可多选">
              {WEEKDAYS.map(d => (
                <button
                  key={d.n}
                  type="button"
                  class="chip"
                  aria-pressed={selDays.has(d.n) ? 'true' : 'false'}
                  onClick={() => update({ weekdays: selDays.has(d.n) ? f.weekdays.filter(x => x !== d.n) : [...f.weekdays, d.n].sort((a, b) => a - b) })}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </fieldset>
        </div>
      )}

      <PeriodPicker f={f} allPeriods={allPeriods} />

      <div class="rooms-pair">
        <fieldset>
          <legend><span>校区</span></legend>
          <div class="chips" role="radiogroup" aria-label="校区">
            {m.campuses.map(c => (
              <button
                key={c.id}
                type="button"
                role="radio"
                class="chip"
                aria-checked={f.campusId === c.id ? 'true' : 'false'}
                onClick={() => update({ campusId: c.id, buildingIds: f.campusId === c.id ? f.buildingIds : [] })}
              >
                {c.name}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend><span>最少座位</span></legend>
          <div class="chips" role="radiogroup" aria-label="最少座位">
            {SEATS.map(s => (
              <button key={s} type="button" role="radio" class="chip" aria-checked={f.minSeats === s ? 'true' : 'false'} onClick={() => update({ minSeats: s })}>
                {s ? s + ' 座以上' : '不限'}
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      {f.campusId && (
        <fieldset>
          <legend>
            <span>楼宇</span>
            <button type="button" class="btn btn-plain btn-sm" onClick={() => openFavorites(m, f.campusId)}>
              <Icon name="star" size="sm" />收藏楼宇
            </button>
          </legend>
          <div class="chips" role="radiogroup" aria-label="楼宇，单选">
            <button type="button" role="radio" class="chip" aria-checked={selB.size ? 'false' : 'true'} onClick={() => update({ buildingIds: [] })}>全部楼宇</button>
            {bs.map(b => (
              <button
                key={b.id}
                type="button"
                role="radio"
                class="chip"
                aria-checked={selB.has(b.id) ? 'true' : 'false'}
                onClick={() => update({ buildingIds: selB.has(b.id) ? [] : [b.id] })}
              >
                {favs.includes(b.id) && <Icon name="star" size="sm" label="已收藏" />}{b.name}
              </button>
            ))}
            {!bs.length && <span class="note">这个校区没有符合条件的楼宇</span>}
          </div>
        </fieldset>
      )}

      <div class="rooms-foot-row">
        <div class="rooms-switch">
          <div>
            <label for="rooms-special" class="t-body">排除实验室、机房等专用教室</label>
            <div class="note">同时隐藏线上授课、操场等非自习场地</div>
          </div>
          <Switch id="rooms-special" label="排除专用教室" checked={f.excludeSpecial} onChange={v => update({ excludeSpecial: v })} />
        </div>
        <div class="rooms-foot-actions">
          {singleBuilding && (
            <Button
              id="rooms-direct-day"
              type="button"
              icon="schedule"
              disabled={!st.demo && !st.network.online}
              onClick={() => push({ name: 'day', params: { b: singleBuilding.id, d: dayTargetDate(f) } })}
            >
              看{singleBuilding.name}全天占用
            </Button>
          )}
          <Button type="submit" variant="primary" icon="search" class="rooms-go" loading={busy.value} disabled={!st.demo && !st.network.online}>查询空教室</Button>
        </div>
      </div>
    </form>
  );
}

function FormSkeleton() {
  return (
    <div class="stack" aria-busy="true" aria-label="正在读取校区与楼宇">
      <Skeleton h={14} w="30%" /><Skeleton h={36} w="70%" />
      <Skeleton h={14} w="20%" /><Skeleton h={96} />
      <Skeleton h={14} w="20%" /><Skeleton h={36} w="90%" />
    </div>
  );
}

// ---------- 结果 ----------
function Results() {
  const r = result.value, err = queryErr.value, m = meta.value;
  const st = state.value;
  const favs = st.prefs.roomFavorites;
  const sort = sortBy.value;
  const kw = resultKeyword.value;
  const typeFilter = resultType.value;
  const favNames = useMemo(() => new Set((m?.buildings ?? []).filter(b => favs.includes(b.id)).map(b => b.name)), [m, favs]);
  const types = useMemo(() => (r ? roomTypesIn(r.rooms) : []), [r]);
  const filtered = useMemo(() => (r ? filterRooms(r.rooms, { keyword: kw, roomType: typeFilter }) : []), [r, kw, typeFilter]);
  const groups = useMemo(() => groupRooms(filtered, favNames, sort), [filtered, favNames, sort]);

  if (busy.value) return (
    <div class="rooms-results" aria-busy="true" aria-label="正在查询空教室">
      <div class="rooms-sum"><Skeleton h={22} w="40%" /></div>
      <Card padded={false}>{[0, 1, 2, 3, 4].map(k => <div key={k} class="nskel card-pad stack"><Skeleton h={16} w="50%" /><Skeleton h={12} w="30%" /></div>)}</Card>
    </div>
  );
  if (err) {
    const retry = { label: '重试', run: () => void searchRooms() };
    if (err.kind === 'incomplete') return <div class="rooms-results"><Banner kind="error" title="数据不完整" action={retry}>{err.text.includes('无法确认') ? '教务返回的教室记录缺页或重复，无法确认哪些教室空闲。为避免误导，这次不显示结果，请稍后重试。' : err.text}</Banner></div>;
    if (err.kind === 'session-expired') return <div class="rooms-results"><Banner kind="warn" title="登录已过期" action={{ label: '重新登录', run: () => void openLogin({ reason: 'expired' }) }}>重新登录后再查询。</Banner></div>;
    return <div class="rooms-results"><Banner kind={err.kind === 'offline' ? 'offline' : 'error'} title={err.title} action={retry}>{err.text}</Banner></div>;
  }
  if (!r) return (
    <div class="rooms-results">
      <EmptyState compact icon="rooms" title="选好条件后查询">选择日期（或周次与星期）、节次和校区后点击查询；单选某栋楼后也可在右下角直接查看该楼 1–10 节全天占用。</EmptyState>
    </div>
  );

  const f = r.form;
  const maxP = (m?.periods?.at(-1) ?? 10);
  const campus = m?.campuses.find(c => c.id === f.campusId)?.name ?? '';
  const dw = dateWeekInfo(f.date, st.calendar, m?.weeks ?? 20);
  const whenText = f.mode === 'week'
    ? `${weeksText(f.weeks)} · ${weekdaysText(f.weekdays)}`
    : dateText(f.date, today.value, dw.inTerm ? dw.week : null);
  const selectedBuildingName = f.buildingIds.length === 1
    ? (m?.buildings.find(b => b.id === f.buildingIds[0])?.name ?? '1 栋楼')
    : f.buildingIds.length > 1 ? f.buildingIds.length + ' 栋楼' : '全部楼宇';
  const scope = [whenText, periodsText(f.periods, maxP), campus, selectedBuildingName, f.minSeats ? f.minSeats + ' 座以上' : ''].filter(Boolean).join(' · ');

  if (!r.rooms.length) return (
    <div class="rooms-results">
      <EmptyState compact icon="search" title="没有符合条件的空教室" actions={<>
        {f.minSeats > 0 && <Button variant="plain" onClick={() => { update({ minSeats: 0 }); void searchRooms(); }}>不限座位再查</Button>}
        {f.buildingIds.length > 0 && <Button variant="plain" onClick={() => { update({ buildingIds: [] }); void searchRooms(); }}>查整个校区</Button>}
      </>}>{scope}。可以少选几节、放宽座位或换个楼宇试试。</EmptyState>
    </div>
  );

  const targetDate = dayTargetDate(f);
  const resolveBuildingId = (g: { building: string; buildingId?: string }) =>
    g.buildingId ?? m?.buildings.find(b => b.name === g.building && b.campusId === f.campusId)?.id;

  return (
    <div class="rooms-results">
      <div class="rooms-sum">
        <div>
          <h2 aria-live="polite">
            找到 {r.rooms.length} 间空教室
            {(kw.trim() || typeFilter) && <span class="note">（筛选后 {filtered.length} 间）</span>}
          </h2>
          <span class="note">{scope}</span>
        </div>
        <Segmented label="排序" size="sm" value={sort} onChange={v => { sortBy.value = v as RoomSort; }} options={[{ value: 'building', label: '按楼宇' }, { value: 'seats', label: '座位多优先' }]} />
      </div>

      <div class="rooms-rfilter">
        <div class="rooms-rsearch">
          <Icon name="search" size="sm" />
          <input
            type="search"
            class="rooms-rinput"
            aria-label="在结果中筛选教室"
            placeholder="在结果中筛教室号或楼宇（如 101、行知）"
            value={kw}
            onInput={e => { resultKeyword.value = (e.currentTarget as HTMLInputElement).value; }}
          />
          {kw && (
            <button type="button" class="rooms-rclear" aria-label="清空筛选" onClick={() => { resultKeyword.value = ''; }}>
              <Icon name="close" size="sm" />
            </button>
          )}
        </div>
        {types.length > 1 && (
          <div class="chips" role="radiogroup" aria-label="按教室类型筛选">
            <button type="button" role="radio" class="chip" aria-checked={!typeFilter ? 'true' : 'false'} onClick={() => { resultType.value = ''; }}>全部类型</button>
            {types.map(t => (
              <button key={t} type="button" role="radio" class="chip" aria-checked={typeFilter === t ? 'true' : 'false'} onClick={() => { resultType.value = typeFilter === t ? '' : t; }}>{t}</button>
            ))}
          </div>
        )}
      </div>

      {!filtered.length ? (
        <EmptyState compact icon="filter" title="没有匹配筛选条件的教室" actions={<Button variant="plain" onClick={() => { resultKeyword.value = ''; resultType.value = ''; }}>清空结果筛选</Button>}>
          可以更换关键词或切回「全部类型」。
        </EmptyState>
      ) : groups.map(g => {
        const id = resolveBuildingId(g);
        return (
          <ListGroup
            key={g.building}
            header={
              <div class="rgroup-bar">
                <span class="rgroup-head">{g.fav && <Icon name="star" size="sm" label="已收藏" />}{g.building} · {g.rooms.length} 间</span>
                {id && (
                  <button
                    type="button"
                    class="btn btn-plain btn-sm rgroup-day"
                    onClick={() => push({ name: 'day', params: { b: id, d: targetDate } })}
                  >
                    全天占用<Icon name="chevron-right" size="sm" />
                  </button>
                )}
              </div>
            }
          >
            {g.rooms.map(room => (
              <ListRow
                key={room.id}
                title={room.name}
                subtitle={[room.type, room.floor && !/^0+(?:层|楼)?$/.test(room.floor) ? room.floor : '', room.freeUntilPeriod ? `空闲到第 ${room.freeUntilPeriod} 节` : ''].filter(Boolean).join(' · ') || undefined}
                value={room.seats !== null && room.seats > 0 ? <span class="rseats">{room.seats} 座</span> : undefined}
                chevron={!!id}
                onClick={id ? () => push({ name: 'day', params: { b: id, d: targetDate, r: room.id } }) : undefined}
              />
            ))}
          </ListGroup>
        );
      })}
    </div>
  );
}

// ---------- 根页 ----------
function RoomsPage({ active }: PageProps) {
  const st = state.value;
  const canQuery = !!st.account || st.demo;
  useEffect(() => { void initForm(); }, []);
  const day = today.value, nowMin = shMinutes(clock.value);
  const allPeriods = periodsOf(st.periods, meta.value?.periods);
  const nextKey = defaultPeriods(st.periods, nowMin, true, allPeriods).join();
  useEffect(() => { rollForm(day, nowMin); }, [day, nextKey, !!form.value]);

  const jwxtOk = st.session.jwxt === 'ok' || st.demo;
  useEffect(() => {
    if (canQuery && (!metaErr.value ? !meta.value : metaErr.value.kind === 'session-expired' && jwxtOk)) void loadMeta();
    if (jwxtOk && queryErr.value?.kind === 'session-expired') queryErr.value = null;
  }, [canQuery, st.account?.username, st.demo, jwxtOk, loginDone.value]);

  // 深链：superimnu://rooms/day/<buildingId>?d=YYYY-MM-DD
  const pending = intent.value;
  useEffect(() => {
    if (!pending || pending.tab !== 'rooms') return;
    intent.value = null;
    const [name, b] = pending.path;
    const d = pending.query?.d;
    if (name === 'day' && b) push({ name: 'day', params: { b, d: d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : today.value } });
  }, [pending]);

  // 桌面键盘：⌘/Ctrl+Enter 提交查询
  useEffect(() => registerKeys('rooms', e => {
    if (!active || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return false;
    void searchRooms();
    return true;
  }), [active]);

  const f = form.value, m = meta.value;
  const expired = !st.demo && !!st.account && st.session.jwxt === 'expired';
  let body;
  if (!st.account && !st.demo) body = (
    <EmptyState icon="rooms" title="登录后查询空教室" actions={<><Button variant="primary" icon="user" onClick={() => void openLogin()}>登录</Button><Button variant="plain" onClick={() => void ctx.app.demo.enter().catch(fail)}>先看看演示</Button></>}>
      空教室需要实时读取内师大教务系统，登录统一身份认证后可用；也可以先进入演示模式离线体验。
    </EmptyState>
  );
  else body = (
    <div class="rooms-layout">
      <Card>{metaErr.value ? (
        <EmptyState compact icon="alert" title={metaErr.value.kind === 'session-expired' ? '登录已过期' : '没能读取校区与楼宇'} actions={metaErr.value.kind === 'session-expired'
          ? <><Button variant="primary" onClick={() => void openLogin({ reason: 'expired' })}>重新登录</Button><Button variant="plain" icon="sync" onClick={() => void loadMeta()}>重试</Button></>
          : <Button icon="sync" onClick={() => void loadMeta()}>重试</Button>}>{metaErr.value.text}</EmptyState>
      ) : f && m ? <QueryForm f={f} m={m} /> : <FormSkeleton />}</Card>
      <Results />
    </div>
  );
  return (
    <div class="page rooms" data-active={active ? '' : undefined}>
      <PageHeader
        title="教室"
        subtitle={st.demo ? '演示模式' : m?.term ? `${m.term} 学期` : undefined}
        actions={
          <Button variant="plain" size="sm" icon="external" onClick={() => void ctx.host.open.url(IMNU_ROOMS_WEB_URL).catch(fail)}>
            在教务网站查看
          </Button>
        }
      />
      {!st.demo && !!st.account && !st.network.online && <Banner kind="offline" title="当前离线">空教室需要联网查询；联网后再试。</Banner>}
      {expired && !queryErr.value && <Banner kind="warn" title="登录已过期" action={{ label: '重新登录', run: () => void openLogin({ reason: 'expired' }) }}>重新登录后才能查询空教室。</Banner>}
      {body}
    </div>
  );
}

// ---------- 子页：楼宇当日 1–10 节占用矩阵 ----------
function DayPage({ route }: PageProps) {
  const [buildingId, setBuildingId] = useState(route?.params?.b ?? '');
  const [focusId, setFocusId] = useState<string | undefined>(route?.params?.r);
  const [date, setDate] = useState(route?.params?.d ?? today.value);
  const [rows, setRows] = useState<RoomDay[] | null>(null);
  const [err, setErr] = useState<Friendly | null>(null);
  const [tries, setTries] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [onlyFree, setOnlyFree] = useState(false);
  const [excludeSpecial, setExcludeSpecial] = useState(() => form.value?.excludeSpecial ?? true);

  const st = state.value;
  const m = meta.value;
  const favs = st.prefs.roomFavorites;
  const building = m?.buildings.find(x => x.id === buildingId);
  const allPeriods = useMemo(() => periodsOf(st.periods, m?.periods), [st.periods, m?.periods]);
  const periodTimes = useMemo(() => new Map(st.periods.map(p => [p.n, `${p.start}–${p.end}`])), [st.periods]);
  const maxP = allPeriods[allPeriods.length - 1] ?? 10;

  useEffect(() => {
    if (!m && (st.account || st.demo)) void loadMeta();
  }, []);

  const jwxtOk = st.session.jwxt === 'ok' || st.demo;
  useEffect(() => { if (jwxtOk && err?.kind === 'session-expired') { setErr(null); setTries(t => t + 1); } }, [jwxtOk, loginDone.value]);

  useEffect(() => {
    if (!buildingId) return;
    let dead = false;
    setRows(null); setErr(null);
    ctx.app.rooms.day(date, buildingId).then(r => { if (!dead) setRows(r); }, e => { if (!dead) setErr(classify(e)); });
    return () => { dead = true; };
  }, [buildingId, date, tries]);

  const list = useMemo(
    () => (rows ? dayRows(rows, known, focusId, { excludeSpecial, onlyFree, keyword, allPeriods }) : []),
    [rows, focusId, excludeSpecial, onlyFree, keyword, allPeriods],
  );
  const allTotal = useMemo(
    () => (rows ? dayRows(rows, known, undefined, { excludeSpecial, allPeriods }).length : 0),
    [rows, excludeSpecial, allPeriods],
  );
  const fr = focusId ? list.find(x => x.id === focusId) : undefined;
  const day = today.value;
  const dw = dateWeekInfo(date, st.calendar, m?.weeks ?? 20);
  const sel = new Set(result.value?.form.mode === 'date' && result.value?.form.date === date ? result.value.form.periods : []);

  async function switchBuilding(anchor: Element | null) {
    if (!m || !building) return;
    const peers = buildingsOf(m, building.campusId, favs, false);
    const picked = await openMenu<string>(
      anchor,
      peers.map(b => ({ value: b.id, label: (favs.includes(b.id) ? '★ ' : '') + b.name, checked: b.id === buildingId })),
      '切换教学楼',
    );
    if (picked && picked !== buildingId) {
      setBuildingId(picked);
      setFocusId(undefined);
      setKeyword('');
    }
  }

  return (
    <div class="page rooms rday-page">
      <PageHeader
        title={building?.name ?? '全天占用'}
        subtitle={`${dateText(date, day, dw.inTerm ? dw.week : null)} · 第 1–${maxP} 节`}
        actions={
          building && (
            <Button variant="plain" size="sm" icon="swap" onClick={e => void switchBuilding(e.currentTarget)}>
              切换楼宇
            </Button>
          )
        }
      />

      <div class="rday-bar">
        <div class="chips" role="radiogroup" aria-label="日期">
          {[0, 1, 2].map(i => {
            const d = addDays(day, i);
            return <button key={d} type="button" role="radio" class="chip" aria-checked={date === d ? 'true' : 'false'} onClick={() => setDate(d)}>{['今天', '明天', '后天'][i]}</button>;
          })}
          <IconButton icon="chevron-left" size="sm" label="前一天" disabled={dw.termStart ? date <= dw.termStart : false} onClick={() => setDate(addDays(date, -1))} />
          <IconButton icon="chevron-right" size="sm" label="后一天" disabled={dw.termEnd ? date >= dw.termEnd : false} onClick={() => setDate(addDays(date, 1))} />
        </div>
        <TextField
          id="rday-date"
          label="选择日期"
          hideLabel
          type="date"
          value={date}
          min={dw.termStart ?? undefined}
          max={dw.termEnd ?? undefined}
          onInput={v => { if (/^\d{4}-\d\d-\d\d$/.test(v)) setDate(v); }}
        />
      </div>

      {err && <Banner kind={err.kind === 'offline' ? 'offline' : 'error'} title={err.kind === 'incomplete' ? '数据不完整' : err.title}
        action={err.kind === 'session-expired' ? { label: '重新登录', run: () => void openLogin({ reason: 'expired' }) } : { label: '重试', run: () => setTries(t => t + 1) }}>{err.text}</Banner>}

      {!err && !rows && <div class="stack" aria-busy="true" aria-label="正在读取全天占用">{[0, 1, 2, 3, 4, 5].map(k => <Skeleton key={k} h={26} />)}</div>}

      {rows && (
        <>
          {fr && (
            <Card class="rday-focus">
              <div class="rday-focus-head">
                <strong>{fr.name}</strong>
                <span class="note">{[fr.type, fr.floor && !/^0+(?:层|楼)?$/.test(fr.floor) ? fr.floor : '', fr.seats !== null && fr.seats > 0 ? `${fr.seats} 座` : ''].filter(Boolean).join(' · ')}</span>
              </div>
              <div class="t-callout rday-focus-free">{freeText([...fr.busy], allPeriods)}</div>
            </Card>
          )}

          <div class="rday-tools">
            <div class="rooms-rsearch">
              <Icon name="search" size="sm" />
              <input
                type="search"
                class="rooms-rinput"
                aria-label="筛选楼内教室"
                placeholder="筛选教室号（如 101）"
                value={keyword}
                onInput={e => setKeyword((e.currentTarget as HTMLInputElement).value)}
              />
              {keyword && (
                <button type="button" class="rooms-rclear" aria-label="清空" onClick={() => setKeyword('')}>
                  <Icon name="close" size="sm" />
                </button>
              )}
            </div>
            <div class="chips" role="group" aria-label="表格过滤">
              <button type="button" class="chip" aria-pressed={onlyFree ? 'true' : 'false'} onClick={() => setOnlyFree(v => !v)}>仅看有空闲</button>
              <button type="button" class="chip" aria-pressed={excludeSpecial ? 'true' : 'false'} onClick={() => setExcludeSpecial(v => !v)}>排除专用教室</button>
            </div>
            <span class="note rday-count">共 {list.length} / {allTotal} 间</span>
          </div>

          <div class="rday-legend" aria-hidden="true">
            <span><i class="lf" />空闲</span>
            <span><i class="lb" />占用</span>
            {sel.size > 0 && <span>描边：已选节次</span>}
            <span class="note">点击任意教室行可查看空闲时段摘要</span>
          </div>

          {list.length ? (
            <div class="rday-wrap" tabIndex={0} role="region" aria-label="全天占用表，可横向滚动">
              <table class="rday">
                <caption class="vh">{(building?.name ?? '') + dateText(date, day, dw.inTerm ? dw.week : null)}各教室第 1 到 {maxP} 节的占用情况</caption>
                <thead>
                  <tr>
                    <th scope="col"><span class="vh">教室</span></th>
                    {allPeriods.map(n => <th key={n} scope="col" title={periodTimes.get(n) ? `第 ${n} 节 ${periodTimes.get(n)}` : `第 ${n} 节`}>{n}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {list.map(x => (
                    <tr
                      key={x.id}
                      class={x.id === focusId ? 'focus' : undefined}
                      onClick={() => setFocusId(x.id)}
                    >
                      <th scope="row" title={[x.name, x.type, x.seats !== null && x.seats > 0 ? `${x.seats}座` : ''].filter(Boolean).join(' · ')}>
                        <span class="rday-rname">{x.name}</span>
                        {x.seats !== null && x.seats > 0 && <small class="rday-rseats">{x.seats}座</small>}
                      </th>
                      {allPeriods.map(n => (
                        <td
                          key={n}
                          class={(x.busy.has(n) ? 'busy' : 'free') + (sel.has(n) ? ' sel' : '')}
                          title={`${x.name} 第 ${n} 节${periodTimes.get(n) ? `（${periodTimes.get(n)}）` : ''}：${x.busy.has(n) ? '占用' : '空闲'}`}
                        >
                          <span class="vh">{x.busy.has(n) ? '占用' : '空闲'}</span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              compact
              icon="rooms"
              title="没有符合条件的教室"
              actions={(onlyFree || excludeSpecial || keyword) ? (
                <Button variant="plain" onClick={() => { setOnlyFree(false); setExcludeSpecial(false); setKeyword(''); }}>显示该楼全部教室</Button>
              ) : undefined}
            >
              {onlyFree ? '这栋楼当天所筛选范围内暂无空闲教室。' : '当前筛选条件下没有可显示的教室。'}
            </EmptyState>
          )}
        </>
      )}
    </div>
  );
}

export default RoomsPage;
export const routes = { day: DayPage };
