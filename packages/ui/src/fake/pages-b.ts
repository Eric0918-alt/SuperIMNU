// FakeApp：登录、空教室、通知、校园服务、网络检测、检查更新的内存实现（教室/通知/更多/登录页使用）。
// 原则：只产生真实核心（packages/core/src）会产生的步骤、错误形状与数据形状——
//   错误：UserError（LoginStep）、NetworkError 形 {kind,status}、SessionExpiredError 形 {site}、ParseError 形 {where}（真实核心对 rooms/notices/campus 抛的是这些原始错误）；
//   演示模式：rooms / campus.jump 抛"请退出演示模式后使用这项服务"、network.check 返回空、update.check 返回 null、notices.refresh 什么都不做、订阅抛"本版本尚未装配此模块"（与 app.ts 一致）。
//   notices.refresh（非加载更多）把成功 / 失败写进 sync.notices（与核心 R13-UI3 一致）。
// 故障注入：测试在运行时 window.__mockHost.prefs.set('fake_faults', {...})（见 Faults），无需改启动参数。
import type { AppState, CampusLink, CaptchaChallenge, HostBridge, LoginStep, ModuleId, NoticeDetail, NoticeItem, NoticeSource, Prefs, Room, RoomDay, RoomMeta, Subscription, SuperJLU, UserError } from '../types.ts';
import type { WritableStore } from './store.ts';
import * as D from './data.ts';
import { dayMs } from '../app/time.ts';

export interface Faults {
  roomsMeta?: 'offline' | 'session';
  roomsQuery?: 'incomplete' | 'offline' | 'session' | 'tech' | 'empty';
  roomsDay?: 'fail' | 'session';
  noticesRefresh?: 'fail' | 'session' | 'partial';
  /** refresh 时生成这么多条通知（性能测试用） */
  notices?: number;
  noticeDetail?: 'fail';
  /** 覆盖通知正文 HTML（XSS 向量测试用） */
  noticeHtml?: string;
  campusJump?: 'session';
  networkCheck?: 'fail' | 'offcampus';
  update?: 'available' | 'fail';
  /** 启动时（init）读取：模拟桌面端首次启动已自动导入旧版离线资料、需要重新登录确认（AppState.legacyLoginNeedsConfirmation） */
  legacyLogin?: boolean;
  /** 启动时（init）读取：宿主报告的提醒已登记到哪天（AppState.classReminderCoveredThrough） */
  reminderThrough?: string | null;
  /** 同步时这些模块失败（ModuleStatus error，错误码为值） */
  sync?: Partial<Record<ModuleId, UserError['code']>>;
}

export const netErr = (kind: 'offline' | 'timeout' | 'tls' | 'dns' | 'http' | 'need-vpn', message: string, status?: number) => Object.assign(new Error(message), { kind, ...(status ? { status } : {}) });
export const sessionErr = (site: string, message = '登录已过期') => Object.assign(new Error(message), { site });
export const parseErr = (where: string, message: string) => Object.assign(new Error(message), { where });
const uerr = (code: UserError['code'], message: string): LoginStep => ({ step: 'error', error: { code, message } });
const DEMO_BLOCK = '请退出演示模式后使用这项服务';
const IDLE: LoginStep = { step: 'idle' };

interface Ctx {
  host: HostBridge; state: WritableStore<AppState>; set(p: Partial<AppState>): void;
  wait(ms?: number): Promise<void>; latency: number; nowIso(): string;
  readIds: Set<string>; exitDemo(): Promise<void>;
}

// ---------- 数据 ----------
export const CAMPUS: CampusLink[] = [
  { id: 'jwxt', name: '内师大教务系统', desc: '课表、成绩、考试、培养方案', url: 'https://jwxt.imnu.edu.cn/', needsVpnOffCampus: false, sso: false },
  { id: 'jwc', name: '教务处官网', desc: '教务通知、教学日历与规章制度', url: 'https://jwc.imnu.edu.cn/', needsVpnOffCampus: false, sso: false },
  { id: 'auth', name: '统一身份认证', desc: '校园门户账号与安全绑定', url: 'https://auth.imnu.edu.cn/', needsVpnOffCampus: false, sso: false },
  { id: 'lib', name: '图书馆', desc: '馆藏检索、借阅与数字资源', url: 'https://lib.imnu.edu.cn/', needsVpnOffCampus: false, sso: false },
];
export const CHANNELS: { id: NoticeSource; name: string; group: string }[] = [
  { id: 'college:cs-tzgg', name: '计算机科学技术学院·通知公告', group: '计算机科学技术学院' },
  { id: 'college:cs-xydt', name: '计算机科学技术学院·学院动态', group: '计算机科学技术学院' },
  { id: 'college:cs-bksjy', name: '计算机科学技术学院·本科生教育', group: '计算机科学技术学院' },
  { id: 'college:cs-yjsjy', name: '计算机科学技术学院·研究生教育', group: '计算机科学技术学院' },
  { id: 'college:cs-kxyj', name: '计算机科学技术学院·科学研究', group: '计算机科学技术学院' },
];
export const ROOM_META: RoomMeta = {
  ...D.ROOM_META,
  buildings: [...D.ROOM_META.buildings, { id: '08', name: '逸夫艺术楼', campusId: '1', roomCount: 12 }],
};
const SPECIAL = /实验|机房|计算机|语音|画室|琴房|舞蹈|研讨|录播|报告厅|会议|工作室|制图|体育|专用|线上|操场/;
const PERIODS10 = Array.from({ length: 10 }, (_, i) => i + 1);
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

function roomsOf(buildingId: string): Room[] {
  const b = ROOM_META.buildings.find(x => x.id === buildingId);
  if (!b) return [];
  const bi = ROOM_META.buildings.indexOf(b), out: Room[] = [];
  if (b.special) {
    for (let i = 1; i <= 3; i++) {
      out.push({ id: `${b.id}-0${i}`, name: `${b.name}${i}号场地`, building: b.name, buildingId: b.id, campusId: b.campusId, seats: 60, type: '体育教室', floor: '1层', special: true });
    }
    return out;
  }
  for (let f = 1; f <= 4; f++) for (let r = 1; r <= 3; r++) {
    const type = f === 4 ? '计算机房' : r === 3 ? '智慧教室' : r === 2 ? '一般教室' : '多媒体教室';
    const name = `${b.name}${f}0${r}`;
    out.push({ id: `${b.id}-${f}0${r}`, name, building: b.name, buildingId: b.id, campusId: b.campusId, seats: 40 + ((f * 7 + r * 13 + bi * 5) % 6) * 20 + (r === 1 ? 80 : 0), type, floor: `${f}层`, special: f === 4 });
  }
  return out;
}
/** 某教室某天某节是否有课（确定性，查询与全天视图一致）。 */
const busyAt = (roomId: string, key: string, p: number) => roomId.endsWith('-102') || hash(roomId + '|' + key + '|' + Math.ceil(p / 2)) % 3 === 0;
const validDate = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(dayMs(s));

const NOTICE_TITLES = ['关于做好{n}工作的通知', '{n}报名通知', '{n}安排的公告', '关于举办{n}的通知', '{n}结果公示', '关于{n}的补充说明'];
const NOTICE_TOPICS = ['期末考试', '学科竞赛', '奖学金评审', '研究生推免', '实验室安全检查', '学术讲座', '体测补测', '校园网维护', '图书馆讲座', '创新创业项目', '教材征订', '寒假离校'];
const DEPTS = ['教务处', '学生处', '研究生院', '图书馆', '信息化中心', '保卫处', '团委', '计算机学院', '数学学院'];

export function createPagesB(c: Ctx) {
  const { state, set, wait, host } = c;
  // 与核心 app.ts 一致：宿主的 network 事件更新 state.network.online（e2e 用 __mockHost.emit({type:'network', online:false}) 模拟离线）
  host.on(e => { if (e.type === 'network') set({ network: { ...state.get().network, online: e.online } }); });
  const faults = async (): Promise<Faults> => ((await host.prefs.get('fake_faults').catch(() => null)) as Faults | null) ?? {};
  const demo = () => state.get().demo;

  // ---------- 通知 ----------
  let extraPages = 0, bulk = 0;
  const PAGE = 15, MAX_PAGES = 4;
  function gen(i: number): Omit<NoticeItem, 'read' | 'matched'> {
    const topic = NOTICE_TOPICS[i % NOTICE_TOPICS.length]!, tpl = NOTICE_TITLES[(i * 7) % NOTICE_TITLES.length]!;
    const t = Date.UTC(2026, 9, 26, 9, 0) - i * 5.3 * 3600_000;
    const d = new Date(t), p = (n: number) => String(n).padStart(2, '0');
    const src: NoticeSource = i % 5 === 3 ? 'college:cs' : i % 11 === 7 ? 'college:math' : 'oa';
    return { id: 'g' + i, source: src, title: tpl.replace('{n}', `2026年${topic}`) + (i > 40 ? `（第${i}号）` : ''), dept: src === 'oa' ? DEPTS[i % DEPTS.length]! : src === 'college:cs' ? '计算机科学与技术学院' : '数学学院',
      publishedAt: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`, pinned: false, url: 'https://oa.example.invalid/notice/g' + i };
  }
  const matchedOf = (n: Pick<NoticeItem, 'source' | 'title' | 'dept'>, subs: Subscription[]) =>
    subs.filter(s => (s.sources === 'all' || s.sources.includes(n.source)) && (n.title + '\n' + n.dept).includes(s.keyword)).map(s => s.id);
  function baseNotices(): NoticeItem[] {
    const subs = state.get().subscriptions;
    const rows: Omit<NoticeItem, 'read' | 'matched'>[] = bulk
      ? Array.from({ length: bulk }, (_, i) => gen(i))
      : [...D.NOTICE_ROWS.map(([source, title, dept, at, pinned], i) => ({ id: 'n' + i, source, title, dept, publishedAt: at, pinned, url: 'https://oa.example.invalid/notice/' + i })),
        ...Array.from({ length: extraPages * PAGE }, (_, i) => gen(i))];
    // 与核心 noticeOrder 一致：置顶在前，再按发布时间倒序
    return rows.map(r => ({ ...r, read: c.readIds.has(r.id), matched: matchedOf(r, subs) }))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
  }
  const rematch = () => { const subs = state.get().subscriptions; set({ notices: state.get().notices.map(n => ({ ...n, matched: matchedOf(n, subs) })) }); };
  const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

  const notices: SuperJLU['notices'] = {
    async refresh(o) {
      const end = { hasMore: false }; // 与核心一致：返回来源是否还有下一页
      if (demo()) return end;
      const f = await faults();
      await wait();
      const done = (s: AppState['sync']['notices']) => o?.more ? {} : { sync: { ...state.get().sync, notices: s } };
      const fail = (e: Error, code: UserError['code']) => { set(done({ status: 'error', at: c.nowIso(), error: { code, message: e.message } })); return e; };
      if (f.noticesRefresh === 'fail') throw fail(netErr('offline', '连不上学校 OA，请检查网络；校外请用 WebVPN'), 'offline');
      if (f.noticesRefresh === 'session') throw fail(sessionErr('oa'), 'session-expired');
      if (o?.more) {
        if (bulk || extraPages >= MAX_PAGES) return end; // 没有更多：与核心一致，静默返回
        extraPages++;
        if (f.noticesRefresh === 'partial') {
          // 契约变更请求中的语义：已取到的页先发布，再报告后续页失败（当前真实核心会吞掉后续页的网络错误或不发布已取到的页）
          set({ notices: baseNotices() });
          throw netErr('timeout', '第 ' + (extraPages + 1) + ' 页读取超时，已显示取到的部分');
        }
      } else { extraPages = 0; bulk = f.notices ?? 0; }
      set({ notices: baseNotices(), ...done({ status: 'ok', at: c.nowIso() }) });
      return { hasMore: !bulk && extraPages < MAX_PAGES };
    },
    search(q) { const k = q.trim().toLowerCase(); return state.get().notices.filter(n => (n.title + '\n' + n.dept).toLowerCase().includes(k)); },
    async detail(id): Promise<NoticeDetail> {
      const f = await faults();
      await wait(c.latency / 2);
      if (f.noticeDetail === 'fail') throw netErr('timeout', '读取通知正文超时');
      const n = state.get().notices.find(x => x.id === id);
      if (!n) throw parseErr('notice.detail', '本地没有这条通知');
      const html = f.noticeHtml ?? `<p>各学院、各单位：</p><p>现将「${n.title}」有关事项通知如下。本条为演示数据，正文由核心按白名单清洗后在沙箱中显示。</p><p><img src="https://oa.example.invalid/img/${id}.png" alt="示意图"></p><ol><li>时间安排见附件。</li><li>如有疑问请联系${n.dept}。</li></ol><table><tr><th>事项</th><th>时间</th></tr><tr><td>报名</td><td>10月28日前</td></tr></table><p><a href="https://oa.example.invalid/notice/${id}">查看原文</a></p><p>${n.dept}<br>2026年10月</p>`;
      const images = [...html.matchAll(/<img[^>]+src="([^"]+)"/g)].map((m, i) => ({ id: id + '#' + i, url: m[1]! }));
      return { ...n, html, text: n.title, attachments: n.source === 'oa' ? [{ name: '附件1：时间安排表.xlsx', url: 'https://oa.example.invalid/att/' + id + '-1.xlsx' }, { name: '附件2：报名表.docx', url: 'https://oa.example.invalid/att/' + id + '-2.docx' }] : [], images };
    },
    async image() { if (demo()) throw new Error('本版本尚未装配此模块'); await wait(c.latency / 3); return { mime: 'image/png', data: PIXEL }; },
    markRead(id) { c.readIds.add(id); set({ notices: state.get().notices.map(n => (n.id === id ? { ...n, read: true } : n)) }); },
    markAllRead(channel) {
      const next = state.get().notices.map(n => {
        if (!channel || n.source === channel) { c.readIds.add(n.id); return { ...n, read: true }; }
        return n;
      });
      set({ notices: next });
    },
    async subscribe(keyword, sources = 'all') {
      if (demo()) throw new Error('本版本尚未装配此模块');
      const k = keyword.trim();
      if (!k) throw parseErr('notices.subscribe', '请输入订阅关键词');
      const existing = state.get().subscriptions.find(s => s.keyword === k && JSON.stringify(s.sources) === JSON.stringify(sources));
      if (existing) return existing;
      const s: Subscription = { id: 'sub' + (state.get().subscriptions.length + 1) + '-' + Date.now().toString(36), keyword: k, sources, createdAt: c.nowIso() };
      set({ subscriptions: [...state.get().subscriptions, s] });
      rematch();
      return s;
    },
    async unsubscribe(id) { if (demo()) return; set({ subscriptions: state.get().subscriptions.filter(s => s.id !== id) }); rematch(); },
    channels: () => CHANNELS,
    async backfill(channel, opts) {
      const range = opts?.range ?? 'all';
      const p = { channel, running: false, range, scanned: 10, total: 10, found: 1, waybackFound: opts?.includeWayback ? 1 : 0, waybackStatus: opts?.includeWayback ? ('ok' as const) : undefined, done: true };
      opts?.onProgress?.(p);
      return p;
    },
    cancelBackfill() {},
    backfillState() { return null; },
  };

  // ---------- 空教室 ----------
  const rooms: SuperJLU['rooms'] = {
    async meta() {
      const f = await faults();
      await wait(c.latency / 2);
      if (!demo() && f.roomsMeta === 'offline') throw netErr('offline', '连不上教务系统');
      if (!demo() && f.roomsMeta === 'session') throw sessionErr('jwxt');
      return ROOM_META;
    },
    async query(q) {
      const targetPeriods = q.periodList?.length
        ? [...new Set(q.periodList)].sort((a, b) => a - b)
        : PERIODS10.slice(q.periods[0] - 1, q.periods[1]);
      if (!q.campusId) throw parseErr('rooms.query', '请选择校区');
      if (!targetPeriods.length || targetPeriods.some(p => !PERIODS10.includes(p))) {
        throw parseErr('rooms.query', '节次应在 1–10 且起始不得晚于结束');
      }
      const keys: string[] = [];
      if (q.weeks?.length || q.weekdays?.length) {
        if (!q.weeks?.length || !q.weekdays?.length) throw parseErr('rooms.query', '请选择周次与星期');
        for (const w of q.weeks) for (const d of q.weekdays) keys.push(`w${w}-d${d}`);
      } else {
        if (!q.date || !validDate(q.date)) throw parseErr('rooms.query', '请选择有效日期');
        keys.push(q.date);
      }
      const f = await faults();
      await wait();
      if (!demo() && f.roomsQuery === 'incomplete') throw parseErr('rooms.query', '教室记录未获取完整，无法确认查询结果');
      if (!demo() && f.roomsQuery === 'offline') throw netErr('timeout', '教务系统响应超时');
      if (!demo() && f.roomsQuery === 'session') throw sessionErr('jwxt');
      if (!demo() && f.roomsQuery === 'tech') throw netErr('http', '空教室接口 getKxjscx 返回 HTTP 502', 502);
      if (!demo() && f.roomsQuery === 'empty') return [];
      const ids = q.buildingIds?.length ? q.buildingIds : ROOM_META.buildings.filter(x => x.campusId === q.campusId).map(x => x.id);
      const kw = q.keyword?.trim().toLowerCase() ?? '';
      return ids.flatMap(roomsOf).filter(r => r.campusId === q.campusId && (!q.minSeats || (r.seats ?? 0) >= q.minSeats)
        && (!q.roomType || r.type === q.roomType)
        && (!kw || r.name.toLowerCase().includes(kw) || r.building.toLowerCase().includes(kw))
        && !(q.excludeSpecial && (r.special || SPECIAL.test(r.type + ' ' + r.name)))
        && !keys.some(k => targetPeriods.some(p => busyAt(r.id, k, p))));
    },
    async day(date, buildingId): Promise<RoomDay[]> {
      if (!validDate(date)) throw parseErr('rooms.day', '请选择有效日期');
      const f = await faults();
      await wait();
      if (!demo() && f.roomsDay === 'fail') throw netErr('timeout', '教务系统响应超时');
      if (!demo() && f.roomsDay === 'session') throw sessionErr('jwxt');
      return roomsOf(buildingId).map(r => ({ roomId: r.id, busy: PERIODS10.filter(p => busyAt(r.id, date, p)), room: r }));
    },
  };

  // ---------- 校园服务 / 网络 / 更新 ----------
  const campus: SuperJLU['campus'] = {
    links: () => CAMPUS.map(x => ({ ...x })),
    async jump(id) {
      if (demo()) throw new Error(DEMO_BLOCK);
      const l = CAMPUS.find(x => x.id === id);
      if (!l) throw parseErr('campus.jump', '未知校园服务');
      const f = await faults();
      await wait(c.latency / 2);
      if (f.campusJump === 'session' && l.sso) throw sessionErr('cas', '学校没有返回有效的登录票据，请重新登录或直接打开校园服务');
      return { url: l.url, viaVpn: false };
    },
  };
  const network: SuperJLU['network'] = {
    async check() {
      if (demo()) return { items: [] };
      const f = await faults();
      await wait();
      if (f.networkCheck === 'fail') throw netErr('offline', '网络不可用');
      const off = f.networkCheck === 'offcampus';
      const items = [
        { name: '统一身份认证', ok: true, ms: 42, detail: 'HTTP 200' },
        { name: '本科教务系统', ok: !off, ms: off ? 6000 : 58, detail: off ? '连接超时' : 'HTTP 200' },
        { name: '教务处官网', ok: !off, ms: off ? 6000 : 71, detail: off ? '连接超时' : 'HTTP 200' },
        { name: '内师大主页', ok: true, ms: 95, detail: 'HTTP 200' },
      ];
      set({ network: { online: state.get().network.online, campus: items.some(i => i.ok), lastCheck: c.nowIso() } });
      return { items };
    },
    async setRoute(r) { await setPref('route', r); },
  };
  const update: SuperJLU['update'] = {
    async check() {
      const st = state.get();
      const info = await host.info();
      if (st.demo || st.prefs.updateChannel === 'off' || info.platform === 'ios') { set({ update: null }); return null; }
      const f = await faults();
      await wait();
      if (f.update === 'fail') throw netErr('http', '暂时无法检查新版本', 503);
      const u = f.update === 'available' ? { latest: '1.2.0', url: 'https://github.com/Eric0918-alt/SuperIMNU/releases/tag/v1.2.0', notes: '修复若干问题，空教室查询更快。' } : null;
      set({ update: u });
      return u;
    },
  };

  // ---------- 偏好（FakeApp 持久化到宿主 prefs，模拟真实核心经 host.store 持久化） ----------
  async function setPref<K extends keyof Prefs>(k: K, v: Prefs[K]) {
    if (k === 'classReminderMinutes' && v !== null && (!Number.isInteger(v) || Number(v) < 0)) throw new Error('请填写有效的提醒分钟数');
    set({ prefs: { ...state.get().prefs, [k]: v } });
    await persistPrefs();
  }
  const persistPrefs = () => host.prefs.set('fake_prefs', state.get().prefs).catch(() => {});
  async function restorePrefs(): Promise<Partial<Prefs> | null> {
    const p = await host.prefs.get('fake_prefs').catch(() => null);
    return p && typeof p === 'object' ? (p as Partial<Prefs>) : null;
  }

  // ---------- 登录（与 packages/core/src/auth/flow.ts 的步骤一致） ----------
  /** 手动图形码的样图（84×32，图上是 1234；FakeApp 专用） */
  const CAPTCHA_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAFQAAAAgCAMAAAC7Bq8kAAAAElBMVEXy8u7w8Oygpbd8g55faIs4Q3GA7OB1AAABKElEQVRIx+1VSRLDMAgLAv//y2UzsS817amdCZfW8VgSQnGu66k/LvoLSAUF3tN9zAqWMQTLUgREjkO2N3ihhK3PoMOqQNmXeo4SwQtTKowEZ1AZKkduIcKcB0mfM7yTa+VEz4ECFe8VwULkCkmZ0tWQjtbkC1S1IVmqYVjL0b+RqW7ugKqU9HTGANVwaHNOIm3eKLiXgBoUzXFI/odIzTse90E3n0wRVzh9UmmK/fJ3oKYI+yDdVLHI1mZGuQnqx2h7pWKSMmM7AvSc1RVz8I6Zjau/4hZLq/3FpztAdxrADqorLW4FFeETHAp+EfjhGUz2y2G9KbihMkrEmubyzfXUJrbcogs6/C2SHTQureWa8vXZ05yiNhyvLCwsx7w8n8FfAH3qs3oBlpkGTDu7GdMAAAAASUVORK5CYII=';
  // 账号约定：密码 wrong → 密码错误；locked → 账号锁定（真实核心对 CAS 提示一律给 wrong-password + 原文）；down → 学校故障；
  // offline → 网络错误；vpn → 需要 VPN；nocode → 无需二次认证直接成功；含 captcha → 第一次发码要求重发；含 manual → 自动识别总失败，
  // 只能手动输入图形码（captcha() 给图，图上是 1234）；busy → 发码被限流；
  // expired → 发码时二次认证会话失效；direct → 直连流程验证码通过后进不了教务（need-vpn，引导改用 WebVPN）。
  // 验证码 000000 或非 6 位数字 → 验证码错误；其他 6 位 → 成功。空密码 + 已保存账号 → 用保存的密码。
  function loginFlow(key: 'login' | 'vpnLogin') {
    let user = '', token = 0, pending = false, codeOk = false, tries = 0, remember = false, manual = false;
    const step = (t: number, s: LoginStep) => { if (t === token) set({ [key]: s } as Partial<AppState>); return t === token ? s : IDLE; };
    function accept() {
      const st = state.get(), vpnRoute = key === 'vpnLogin';
      set({
        account: { username: user, studentId: '2024010101', name: '张三' },
        savedAccounts: remember ? [...new Set([...st.savedAccounts, user])] : st.savedAccounts,
        session: { jwxt: 'ok', vpn: vpnRoute ? 'ok' : st.session.vpn, checkedAt: c.nowIso() },
        prefs: { ...st.prefs, route: vpnRoute ? 'webvpn' : 'direct' },
        legacyLoginNeedsConfirmation: undefined, // 核心只在旧版课表无法并入当前账号时继续提示；fake 视为已并入
      });
      void persistPrefs();
    }
    return {
      async start(username: string, password: string, rem: boolean): Promise<LoginStep> {
        const t = ++token;
        if (demo()) await c.exitDemo();
        user = username.trim().replace(/@.*$/, '').toLowerCase(); pending = false; codeOk = false; tries = 0; remember = rem; manual = false;
        const useSaved = !password.trim() && state.get().savedAccounts.includes(user);
        if (!user || (!password.trim() && !useSaved)) return step(t, uerr('wrong-password', '请填写统一身份认证账号（邮箱前缀）和密码'));
        step(t, { step: 'submitting' });
        await wait();
        if (t !== token) return IDLE;
        if (password === 'wrong') return step(t, uerr('wrong-password', '用户名或密码错误（账号用邮箱前缀，不是学号）'));
        if (user === 'locked') return step(t, uerr('wrong-password', '您的账号已被锁定，请 30 分钟后再试'));
        if (user === 'down') return step(t, uerr('school-down', '统一身份认证服务暂时不可用，请稍后再试'));
        if (user === 'offline') return step(t, uerr('offline', '连不上统一身份认证，请检查网络或切换到 WebVPN'));
        if (user === 'vpn') return step(t, uerr('need-vpn', '校外网络无法直连教务，请改用 WebVPN 登录'));
        if (user === 'nocode') { accept(); return step(t, { step: 'success', username: user }); }
        pending = true;
        return step(t, { step: 'need-second-factor' });
      },
      /** 与核心 auth/flow.ts captcha() 一致：账号密码通过后才能取图；取图后下一次 sendCode 才接受手填的四位数字。 */
      async captcha(): Promise<CaptchaChallenge> {
        const t = token;
        if (!pending) throw Object.assign(new Error('请先完成账号密码验证'), { name: 'ParseError' });
        manual = false;
        await wait();
        if (t !== token) throw Object.assign(new Error('该登录流程已结束'), { name: 'SessionExpiredError' });
        manual = true;
        return { mime: 'image/png', data: CAPTCHA_PNG };
      },
      async sendCode(captcha?: string): Promise<LoginStep> {
        const t = token;
        if (!pending) return step(t, uerr('session-expired', '登录流程已失效，请重新输入账号密码'));
        if (captcha !== undefined && (!manual || !/^\d{4}$/.test(captcha))) return step(t, { step: 'need-second-factor', retry: true, error: '请输入本次图片中的四位数字' });
        manual = false;
        step(t, { step: 'sending-code' });
        await wait();
        if (t !== token) return IDLE;
        tries++;
        if (user === 'busy') return step(t, uerr('rate-limited', '发送太频繁，请稍后再试'));
        if (user === 'expired') { pending = false; return step(t, uerr('session-expired', '二次认证会话已失效，请重新输入账号密码')); }
        if (captcha !== undefined && captcha !== '1234') return step(t, { step: 'need-second-factor', retry: true, error: '图形验证码不正确，请查看新图片' });
        if (captcha !== undefined && user.includes('busy')) return step(t, uerr('rate-limited', '发送太频繁，请稍后再试'));
        const auto = '暂时没能自动通过校验，请点「重新发送」再试一次或手动输入';
        if (captcha === undefined && (user.includes('manual') || (user.includes('captcha') && tries < 2))) return step(t, { step: 'need-second-factor', retry: true, error: auto });
        codeOk = true;
        return step(t, { step: 'code-sent' });
      },
      async verify(code: string): Promise<LoginStep> {
        const t = token;
        code = code.trim();
        if (!code) return step(t, uerr('need-second-factor', '请输入微信验证码'));
        if (!pending) return step(t, uerr('session-expired', '登录流程已失效，请重新输入账号密码'));
        if (!codeOk) return step(t, uerr('need-second-factor', '请先发送微信验证码'));
        step(t, { step: 'verifying' });
        await wait();
        if (t !== token) return IDLE;
        if (!/^\d{6}$/.test(code) || code === '000000') return step(t, { step: 'code-sent', error: '微信验证码不正确或已过期' }); // 与核心 auth/flow.ts OTP_WRONG 一致
        if (key === 'login' && user === 'direct') { pending = false; return step(t, uerr('need-vpn', '二次认证已返回跳转，但后续连接失败；尚未完成登录。连接超时。可通过应用内 WebVPN 继续，无需重发验证码。')); }
        accept();
        return step(t, { step: 'success', username: user });
      },
      cancel() { token++; pending = false; manual = false; set({ [key]: IDLE } as Partial<AppState>); },
    };
  }

  return { baseNotices, notices, rooms, campus, network, update, setPref, restorePrefs, loginFlow, faults };
}
