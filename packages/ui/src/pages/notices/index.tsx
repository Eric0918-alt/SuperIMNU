// 通知：按「官网 → 栏目」先筛选后抓取（不同网站绝不合并显示）、单栏目全量在榜抓取与历史编号回溯、全部已读、按时间正序/倒序排序、SafeHtml 沙箱正文与附件、关键词订阅管理。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { effect, signal } from '@preact/signals';
import type { BackfillProgress, BackfillRange, NoticeDetail, NoticeItem, NoticeSource } from '../../types.ts';
import type { NoticeRefreshResult } from '../../../../core/src/notices/index.ts';
import { state, ctx, today, isMobile, loginDone, onScopeChange, profileOf } from '../../app/context.ts';
import { push, pop, goTab, intent, dispatch } from '../../app/nav.ts';
import { registerKeys } from '../../app/keys.ts';
import { toast } from '../../app/toast.ts';
import type { PageProps } from '../../app/tabs.tsx';
import { PageHeader, IconButton, Button, Card, ListGroup, ListRow, EmptyState, Skeleton, Banner, Badge, Icon, SearchField, Segmented, Switch, TextField } from '../../components/index.ts';
import { SafeHtml } from '../../components/SafeHtml.tsx'; // 直接引用：经组件出口引用会把 SafeHtml 拉进首屏共享块
import { adoptCss } from '../login/css.ts';
import { classify, type Friendly } from '../login/errors.ts';
import sharedCss from '../login/shared.css' with { type: 'text' };
import css from './notices.css' with { type: 'text' };
import { applyFilter, columnLabel, extOf, fullDateText, groupSites, isPartial, scopeText, sortByTime, timeText, type Channel, type Filter, type SiteGroup, type SortDir } from './logic.ts';

adoptCss('pages-b', sharedCss as string);
adoptCss('notices', css as string);

// ---------- 页面级状态（根页与子页共享；切 tab 不丢） ----------
// 初始未选择官网（null），必须先筛选官网/栏目后再抓取，且严格单站单栏目隔离展示
const selectedSiteId = signal<string | null>(null);
const selectedChannel = signal<NoticeSource | null>(null);
const pickerOpen = signal(false);
const siteQuery = signal('');
const query = signal('');
const filter = signal<Filter>('all');
const sortDir = signal<SortDir>('desc');
const busy = signal<'refresh' | 'more' | null>(null);
const moreErr = signal<{ f: Friendly; partial: boolean } | null>(null);
const backfillRange = signal<BackfillRange>('all');
const includeWayback = signal(false);
const backfillMap = signal<Partial<Record<NoticeSource, BackfillProgress>>>({});
const backfillPanelOpen = signal(true);

effect(() => { if (loginDone.value && moreErr.peek()?.f.kind === 'session-expired') moreErr.value = null; });
const exhausted = signal(false);
onScopeChange(profile => {
  if (profile) {
    dispatch({ type: 'root', tab: 'notices' });
    moreErr.value = null;
    exhausted.value = false;
  }
});
let lastNoticesStatus: string | undefined;
effect(() => {
  const s = state.value.sync.notices.status;
  if (lastNoticesStatus === 'running' && s !== 'running') { exhausted.value = false; if (s === 'ok') moreErr.value = null; }
  lastNoticesStatus = s;
});

const fail = (e: unknown) => { toast(classify(e).text, { kind: 'error' }); };
const openUrl = (u: string) => ctx.host.open.url(u).catch(fail);
const openLogin = (o?: { reason?: 'expired' }) => import('../login/index.tsx').then(m => m.openLogin(o)).catch(fail);
const openNotice = (id: string) => push({ name: 'detail', params: { id } });
let channelCache: Channel[] | null = null;
const channels = (): Channel[] => (channelCache ??= ctx.app.notices.channels());

function chooseChannel(siteId: string, ch: NoticeSource) {
  selectedSiteId.value = siteId;
  selectedChannel.value = ch;
  pickerOpen.value = false;
  filter.value = 'all';
  query.value = '';
}

/** 仅刷新当前选中的单个栏目（绝不跨站抓取）。 */
export async function refreshNotices(more = false, explicitChannel?: NoticeSource) {
  const st = state.value, owner = profileOf(st);
  const channel = explicitChannel ?? selectedChannel.value;
  if (busy.value || st.demo || !channel) return;
  const before = more ? st.notices.map(n => n.id) : [];
  busy.value = more ? 'more' : 'refresh';
  try {
    const r = await ctx.app.notices.refresh(more ? { more: true, channel } : { channel }) as NoticeRefreshResult;
    if (owner !== profileOf(state.peek())) return;
    moreErr.value = more && r.partial ? { f: classify(r.error), partial: true } : null;
    exhausted.value = more && !r.hasMore;
  } catch (e) {
    if (more && owner === profileOf(state.peek())) moreErr.value = { f: classify(e), partial: isPartial(before, state.value.notices) };
  } finally { busy.value = null; }
}

async function startBackfill(channel: NoticeSource, resume: boolean) {
  const st = state.value;
  if (st.demo || !ctx.app.notices.backfill) return;
  const range = backfillRange.value;
  const wb = includeWayback.value;
  try {
    const final = await ctx.app.notices.backfill(channel, {
      range,
      resume,
      includeWayback: wb,
      ratePerSecond: 2,
      onProgress(p) {
        backfillMap.value = { ...backfillMap.value, [channel]: p };
      },
    });
    backfillMap.value = { ...backfillMap.value, [channel]: final };
    if (final.done) {
      const live = final.liveCount ?? 0;
      const delisted = final.delistedCount ?? final.found;
      const totalHit = live + delisted;
      const wbText = final.waybackFound > 0 ? `，档案馆补回 ${final.waybackFound} 条` : '';
      toast(`回溯完成：本栏目共 ${totalHit} 条（官网在榜 ${live} 条，已下架 ${delisted} 条${wbText}）`, { kind: 'ok' });
    } else {
      toast('已暂停回溯，进度已保存，随时可继续');
    }
  } catch (e) {
    fail(e);
  }
}

function pauseBackfill(channel: NoticeSource) {
  ctx.app.notices.cancelBackfill?.(channel);
}

// ---------- 列表 ----------
const CHUNK = 50, EST = 76;
interface ListProps { items: NoticeItem[]; names: ReadonlyMap<string, string>; subs: ReadonlyMap<string, string>; day: string }
function NoticeList({ items, names, subs, day }: ListProps) {
  const n = Math.ceil(items.length / CHUNK);
  const [live, setLive] = useState<ReadonlySet<number>>(() => new Set([0, 1]));
  const heights = useRef(new Map<number, number>());
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const seen = new Map<number, boolean>();
    const io = new IntersectionObserver(es => {
      let changed = false;
      for (const e of es) {
        if (!e.boundingClientRect.width && !e.boundingClientRect.height) continue;
        const k = Number((e.target as HTMLElement).dataset.k);
        if (seen.get(k) !== e.isIntersecting) { seen.set(k, e.isIntersecting); changed = true; }
      }
      if (!changed) return;
      const next = new Set<number>();
      for (const [k, v] of seen) if (v) next.add(k);
      if (!next.size) return;
      setLive(prev => (prev.size === next.size && [...next].every(k => prev.has(k)) ? prev : next));
    }, { root: el.closest('.stack-page'), rootMargin: '150% 0px 150% 0px' });
    for (const c of el.querySelectorAll<HTMLElement>('.nchunk')) io.observe(c);
    return () => io.disconnect();
  }, [n]);
  useLayoutEffect(() => {
    for (const c of root.current?.querySelectorAll<HTMLElement>('.nchunk[data-live]') ?? []) {
      if (c.firstElementChild && (c.firstElementChild as HTMLElement).offsetHeight) heights.current.set(Number(c.dataset.k), c.offsetHeight);
    }
  });
  const chunks = [];
  for (let k = 0; k < n; k++) {
    const from = k * CHUNK, to = Math.min(items.length, from + CHUNK);
    if (!live.has(k)) { chunks.push(<div key={k} class="nchunk" data-k={k} role="none" style={{ height: (heights.current.get(k) ?? (to - from) * EST) + 'px' }} />); continue; }
    const rows = [];
    for (let i = from; i < to; i++) {
      const it = items[i]!;
      const kw = it.matched.map(id => subs.get(id)).filter(Boolean);
      const dateStr = fullDateText(it.publishedAt) || timeText(it.publishedAt, day);
      rows.push(
        <div key={it.id} role="listitem" aria-setsize={items.length} aria-posinset={i + 1} class={'nrow ' + (it.read ? 'read' : 'unread')}>
          <button type="button" class="nrow-btn" onClick={() => openNotice(it.id)}>
            <span class="nrow-dot" aria-hidden="true" />
            <span class="nrow-main">
              <span class="nrow-title">
                {!it.read && <span class="vh">未读，</span>}
                {it.pinned && <span class="pill-warn">置顶</span>}
                {it.listed === false && <span class="pill-warn">已下架</span>}
                {it.origin === 'wayback' && <span class="pill-info">档案馆</span>}
                {it.title}
              </span>
              <span class="nrow-meta t-footnote">
                <span class="nrow-src">{columnLabel(it.source, names)}</span>
                {kw.length > 0 && <span class="pill-ok">订阅：{kw.slice(0, 2).join('、')}</span>}
                {it.publishedAt && <time dateTime={it.publishedAt}>{dateStr}</time>}
              </span>
            </span>
          </button>
        </div>,
      );
    }
    chunks.push(<div key={k} class="nchunk" data-k={k} data-live="" role="none" style={{ containIntrinsicSize: `auto ${heights.current.get(k) ?? (to - from) * EST}px` }}>{rows}</div>);
  }
  return <div ref={root} class="nlist" role="list" aria-label={`通知列表，共 ${items.length} 条`}>{chunks}</div>;
}

function ListSkeleton() {
  return (
    <div class="nlist" aria-busy="true" aria-label="正在读取通知">
      {[0, 1, 2, 3, 4, 5].map(k => <div key={k} class="nskel"><Skeleton h={16} w={k % 2 ? '86%' : '72%'} /><Skeleton h={12} w="40%" /></div>)}
    </div>
  );
}

function FailBanner({ f, more = false, partial = false }: { f: Friendly; more?: boolean; partial?: boolean }) {
  const retry = { label: more && partial ? '重试翻页' : '重试', run: () => void refreshNotices(more) };
  if (f.kind === 'session-expired') return <Banner kind="warn" title="登录已过期" action={{ label: '重新登录', run: () => void openLogin({ reason: 'expired' }) }}>重新登录后再试；下面是之前取到的通知。</Banner>;
  if (f.kind === 'need-vpn') return <Banner kind="warn" title="校外需要 WebVPN" action={{ label: '去切换', run: () => { goTab('more'); push({ name: 'network' }, 'more'); } }}>{f.text}</Banner>;
  if (partial) return <Banner kind="warn" title="只取到了一部分通知" action={retry}>{f.text} 已显示取到的部分，可以稍后重试。</Banner>;
  return more ? <Banner kind={f.kind === 'offline' ? 'offline' : 'error'} title={f.title} action={retry}>{f.text}</Banner>
    : <Banner kind="warn" title="通知同步失败" action={retry}>{f.text}</Banner>;
}

function OutcomeBanner() {
  const st = state.value, s = st.sync.notices, m = moreErr.value;
  if (st.demo) return null;
  const f = s.status === 'error' && s.error ? classify(s.error) : null;
  const same = f && m && f.kind === m.f.kind && (f.kind === 'session-expired' || f.kind === 'need-vpn');
  return <>{f && <FailBanner f={f} partial={'partial' in s && s.partial === true} />}{m && !same && <FailBanner f={m.f} more partial={m.partial} />}</>;
}

// ---------- 官网筛选面板（先筛选官网和栏目，再抓取，不同网站绝不合并） ----------
function SitePicker({
  sites, cachedByChannel, activeChannel, onPick, onClose,
}: {
  sites: readonly SiteGroup[];
  cachedByChannel: ReadonlyMap<NoticeSource, number>;
  activeChannel: NoticeSource | null;
  onPick: (siteId: string, ch: NoticeSource) => void;
  onClose?: () => void;
}) {
  const sq = siteQuery.value;
  const filtered = useMemo(() => groupSites(sites.flatMap(s => s.channels), sq), [sites, sq]);
  return (
    <div class="nsite-picker">
      <div class="sec-head">
        <h2>选择学院或管理机构官网</h2>
        {onClose && <Button size="sm" variant="plain" onClick={onClose}>收起</Button>}
      </div>
      <p class="note">请先选定目标官网和栏目，再按需刷新或回溯历史；不同网站的通知独立展示，不会合并混杂。</p>
      {sites.length > 2 && <SearchField value={sq} onInput={v => { siteQuery.value = v; }} placeholder="搜索学院、机构或栏目" label="筛选官网" />}
      {filtered.length === 0 ? (
        <EmptyState compact icon="search" title={`没有找到「${sq.trim()}」`}>换个学院或机构名称试试。</EmptyState>
      ) : filtered.map(site => {
        const siteCached = site.channels.reduce((sum, c) => sum + (cachedByChannel.get(c.id) ?? 0), 0);
        return (
          <Card key={site.siteId} class="nsite-card" padded={false}>
            <div class="nsite-card-head">
              <div class="nsite-current">
                <Icon name="globe" size="sm" />
                <h2>{site.siteName}</h2>
                <Badge>{site.category}</Badge>
              </div>
              <span class="note">{site.channels.length} 个栏目{siteCached > 0 ? ` · 本机已归档 ${siteCached} 条` : ''}</span>
            </div>
            <div class="nsite-cols" role="group" aria-label={`${site.siteName} 栏目列表`}>
              {site.channels.map(c => {
                const count = cachedByChannel.get(c.id) ?? 0;
                const pressed = activeChannel === c.id;
                return (
                  <button key={c.id} type="button" class="chip" aria-pressed={pressed ? 'true' : 'false'} onClick={() => onPick(site.siteId, c.id)}>
                    {c.columnName ?? c.name}
                    {count > 0 && <span class="chip-count">{count}</span>}
                  </button>
                );
              })}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

// ---------- 历史回溯面板 ----------
function BackfillPanel({
  target, channelName, liveCount, delistedCount, canNet,
}: {
  target: NoticeSource;
  channelName: string;
  liveCount: number;
  delistedCount: number;
  canNet: boolean;
}) {
  const live = backfillMap.value[target] ?? ctx.app.notices.backfillState?.(target) ?? null;
  const running = !!live?.running;
  const range = backfillRange.value;
  const wb = includeWayback.value;
  const hasSavedProgress = !!live && !live.done && live.scanned > 0 && live.range === range;
  const pct = live && live.total > 0 ? Math.min(100, Math.round((live.scanned / live.total) * 100)) : 0;
  const totalHit = liveCount + delistedCount;

  if (!canNet || !ctx.app.notices.backfill) return null;

  return (
    <Card class="nbackfill" padded={false}>
      <div class="nbackfill-head">
        <div class="nbackfill-title">
          <strong>历史通知回溯</strong>
          <span class="note">
            目标：{channelName} · 回溯前会自动校对官网当前在榜列表，再按每秒 2 次限速排查全站编号以找回已下架公示
          </span>
        </div>
        <div class="nbackfill-actions">
          {running ? (
            <Button size="sm" variant="secondary" onClick={() => pauseBackfill(target)}>暂停回溯</Button>
          ) : hasSavedProgress ? (
            <>
              <Button size="sm" variant="primary" icon="sync" onClick={() => void startBackfill(target, true)}>继续回溯</Button>
              <Button size="sm" variant="plain" onClick={() => void startBackfill(target, false)}>重头扫</Button>
            </>
          ) : (
            <Button size="sm" variant="primary" icon="sync" onClick={() => void startBackfill(target, false)}>
              {live?.done ? '重新回溯' : '开始回溯'}
            </Button>
          )}
        </div>
      </div>
      <div class="nbackfill-controls">
        <Segmented
          label="回溯范围"
          size="sm"
          value={range}
          onChange={v => { if (!running) backfillRange.value = v as BackfillRange; }}
          options={[
            { value: 'all' as const, label: '全部历史' },
            { value: '2y' as const, label: '近 2 年' },
            { value: '1y' as const, label: '近 1 年' },
          ]}
        />
        <label class="nbackfill-wb" for="nbackfill-wb-sw">
          <Switch
            id="nbackfill-wb-sw"
            label="同时从互联网档案馆补充已删除页面"
            checked={wb}
            disabled={running}
            onChange={v => { includeWayback.value = v; }}
          />
          <span>互联网档案馆补充（可选）</span>
        </label>
      </div>
      {live && (live.total > 0 || running || live.waybackStatus) && (
        <div class="nbackfill-prog" aria-live="polite">
          <div class="nbackfill-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div class="nbackfill-fill" style={{ width: pct + '%' }} />
          </div>
          <div class="nbackfill-stat">
            <span>
              {running ? '正在排查全站编号' : live.done ? '全站编号排查完成' : '已暂停排查'}：{live.scanned} / {live.total} 个（{pct}%）
              · 本栏目累计 {totalHit} 条（官网在榜 {liveCount} 条，已下架 {delistedCount} 条）
              {live.waybackStatus === 'running' && ' · 正在查询互联网档案馆…'}
              {live.waybackFound > 0 && ` · 档案馆补回 ${live.waybackFound} 条`}
              {live.waybackStatus === 'unavailable' && ' · 互联网档案馆暂不可用'}
            </span>
          </div>
        </div>
      )}
    </Card>
  );
}

// ---------- 根页 ----------
function NoticesPage({ active }: PageProps) {
  const st = state.value;
  const q = query.value, f = filter.value, dir = sortDir.value, day = today.value;
  const root = useRef<HTMLDivElement>(null);

  const allChannels = useMemo(() => channels(), []);
  const sites = useMemo(() => groupSites(allChannels), [allChannels]);
  const names = useMemo(() => new Map(allChannels.map(c => [c.id as string, c.name])), [allChannels]);
  const subs = useMemo(() => new Map(st.subscriptions.map(s => [s.id, s.keyword])), [st.subscriptions]);

  const cachedByChannel = useMemo(() => {
    const m = new Map<NoticeSource, number>();
    for (const n of st.notices) m.set(n.source, (m.get(n.source) ?? 0) + 1);
    return m;
  }, [st.notices]);

  // 演示模式下默认展示第一个有数据的站点；正常模式必须先筛选官网/栏目
  const activeChannel: NoticeSource | null = selectedChannel.value
    ?? (st.demo ? (st.notices[0]?.source ?? null) : null);
  const activeSite: SiteGroup | null = useMemo(() => {
    if (selectedSiteId.value) return sites.find(s => s.siteId === selectedSiteId.value) ?? null;
    if (activeChannel) return sites.find(s => s.channels.some(c => c.id === activeChannel)) ?? null;
    return null;
  }, [sites, selectedSiteId.value, activeChannel]);

  // 严格只保留当前选中栏目的通知（绝不把不同网站或不同栏目混在一起）
  const channelItems = useMemo(
    () => (activeChannel ? st.notices.filter(n => n.source === activeChannel) : []),
    [st.notices, activeChannel],
  );
  const searchedItems = useMemo(() => {
    const k = q.trim().toLowerCase();
    return k ? channelItems.filter(n => (n.title + '\n' + n.dept).toLowerCase().includes(k)) : channelItems;
  }, [channelItems, q]);
  const items = useMemo(() => sortByTime(applyFilter(searchedItems, f), dir), [searchedItems, f, dir]);

  const counts = useMemo(() => {
    let unread = 0, matched = 0, delisted = 0, listed = 0;
    for (const n of channelItems) {
      if (!n.read) unread++;
      if (n.matched.length) matched++;
      if (n.listed === false) delisted++;
      else listed++;
    }
    return { total: channelItems.length, unread, matched, delisted, listed };
  }, [channelItems]);

  const list = useMemo(() => <NoticeList key={(activeChannel ?? '') + '|' + q + '|' + f + '|' + dir} items={items} names={names} subs={subs} day={day} />, [activeChannel, items, names, subs, day]);

  // 深链：superjlu://notices/detail/<id>、superjlu://notices/manage
  const pending = intent.value;
  useEffect(() => {
    if (!pending || pending.tab !== 'notices') return;
    intent.value = null;
    const [name, id] = pending.path;
    if (name === 'detail' && id) openNotice(id);
    else if (name === 'manage') push({ name: 'manage' });
  }, [pending]);
  useEffect(() => registerKeys('notices', e => {
    if (e.key !== '/') return false;
    root.current?.querySelector<HTMLInputElement>('.search-input')?.focus();
    return true;
  }), []);
  useEffect(() => {
    const el = root.current, sc = el?.closest<HTMLElement>('.stack-page'), ind = el?.querySelector<HTMLElement>('.ptr');
    if (!el || !sc || !ind || !isMobile.value) return;
    let y0 = -1, pull = 0;
    const reset = () => { y0 = -1; pull = 0; ind.style.height = ''; ind.classList.remove('ready'); };
    const start = (e: TouchEvent) => { y0 = sc.scrollTop <= 0 && e.touches.length === 1 ? e.touches[0]!.clientY : -1; pull = 0; };
    const move = (e: TouchEvent) => {
      if (y0 < 0) return;
      pull = Math.max(0, Math.min(96, (e.touches[0]!.clientY - y0) * 0.5));
      ind.style.height = pull + 'px';
      ind.classList.toggle('ready', pull >= 64);
    };
    const end = () => { const go = y0 >= 0 && pull >= 64; reset(); if (go && selectedChannel.value) void refreshNotices(); };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', reset);
    return () => { el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', reset); };
  }, []);

  const canNet = !st.demo;
  const b = busy.value;
  const s = st.sync.notices, at = s.at;
  const activeChannelName = activeChannel ? (names.get(activeChannel) ?? activeChannel) : '';
  const subtitle = st.demo
    ? '演示数据'
    : !activeChannel
      ? '请先筛选要查看的学院或机构官网'
      : b === 'refresh'
        ? '正在刷新当前栏目…'
        : s.status === 'error'
          ? undefined
          : at
            ? `${activeChannelName} · 更新于 ${timeText(at, day)}`
            : `${activeChannelName} · 公开官网直连`;

  const markAllRead = () => {
    if (!activeChannel || counts.unread === 0) return;
    const n = counts.unread;
    ctx.app.notices.markAllRead?.(activeChannel);
    toast(`已将本栏目 ${n} 条通知标为已读`, { kind: 'ok' });
  };

  const chip = (v: Filter, label: string, n?: number) => (
    <button key={v} type="button" class="chip" aria-pressed={f === v ? 'true' : 'false'} onClick={() => { filter.value = f === v && v !== 'all' ? 'all' : v; }}>
      {label}{n !== undefined && <span class="chip-count">{n}</span>}
    </button>
  );

  let body;
  if (!activeChannel) {
    body = (
      <SitePicker
        sites={sites}
        cachedByChannel={cachedByChannel}
        activeChannel={null}
        onPick={chooseChannel}
      />
    );
  } else if (!channelItems.length) {
    if (b === 'refresh' || st.sync.notices.status === 'running') body = <ListSkeleton />;
    else if (st.demo) body = <EmptyState icon="notices" title="该栏目暂无演示通知">切换其他栏目或退出演示后查看真实官网通知。</EmptyState>;
    else body = (
      <EmptyState icon="notices" title={`「${activeChannelName}」尚未抓取`} actions={<>
        <Button variant="primary" icon="sync" onClick={() => void refreshNotices(false, activeChannel)}>刷新在榜列表</Button>
        {ctx.app.notices.backfill && (
          <Button variant="secondary" icon="clock" onClick={() => void startBackfill(activeChannel, false)}>回溯全部历史</Button>
        )}
      </>}>
        点击「刷新在榜列表」抓取官网当前分页；或直接点击「回溯全部历史」自动校对在榜列表并找回已下架的历史公示。
      </EmptyState>
    );
  } else if (!items.length) {
    body = (
      <EmptyState compact icon="search" title={q.trim() ? `没有找到「${q.trim()}」` : f === 'delisted' ? '本栏目暂无已下架通知' : f === 'listed' ? '本栏目暂无官网在榜通知' : f === 'unread' ? '本栏目已全部已读' : '本栏目暂无订阅命中'}
        actions={<Button variant="plain" onClick={() => { query.value = ''; filter.value = 'all'; }}>清除筛选</Button>}>
        {f === 'delisted' ? '点击上方「开始回溯」即可探测并找回已从官网列表撤下的历史通知。' : '换个关键词或筛选条件试试。'}
      </EmptyState>
    );
  } else {
    body = list;
  }

  return (
    <div class="page notices" ref={root} data-active={active ? '' : undefined}>
      <div class="ptr" aria-hidden="true"><Icon name="sync" size="sm" /><span class="ptr-pull">下拉刷新</span><span class="ptr-go">松开刷新</span></div>
      <PageHeader title="通知" subtitle={subtitle} actions={<>
        <Button size="sm" variant={pickerOpen.value || !activeChannel ? 'primary' : 'secondary'} icon="filter" onClick={() => { pickerOpen.value = !pickerOpen.value; }}>
          {activeSite ? '筛选官网' : '选择官网'}
        </Button>
        {canNet && activeChannel && (
          <IconButton icon="sync" label={b === 'refresh' ? '正在刷新' : '刷新当前栏目'} class={b === 'refresh' ? 'spin' : undefined} disabled={!!b} onClick={() => void refreshNotices(false, activeChannel)} />
        )}
        {canNet && activeChannel && ctx.app.notices.backfill && (
          <Button size="sm" variant={backfillPanelOpen.value ? 'secondary' : 'plain'} onClick={() => { backfillPanelOpen.value = !backfillPanelOpen.value; }}>
            {backfillPanelOpen.value ? '收起回溯' : '历史回溯'}
          </Button>
        )}
        <IconButton icon="sliders" label="关键词订阅" onClick={() => push({ name: 'manage' })} />
      </>} />
      {!st.network.online && <Banner kind="offline" title="当前离线">显示的是本机已归档的通知；联网后再刷新或回溯。</Banner>}
      <OutcomeBanner />

      {activeChannel && pickerOpen.value && (
        <SitePicker
          sites={sites}
          cachedByChannel={cachedByChannel}
          activeChannel={activeChannel}
          onPick={chooseChannel}
          onClose={() => { pickerOpen.value = false; }}
        />
      )}

      {activeSite && activeChannel && (
        <Card class="nsite-bar" padded={false}>
          <div class="nsite-row">
            <div class="nsite-current">
              <Icon name="globe" size="sm" />
              <strong>{activeSite.siteName}</strong>
              <Badge>{activeSite.category}</Badge>
            </div>
            <Button size="sm" variant="plain" onClick={() => { pickerOpen.value = !pickerOpen.value; }}>
              {pickerOpen.value ? '收起官网列表' : '切换官网'}
            </Button>
          </div>
          <div class="chips chips-scroll nchips" role="group" aria-label={`${activeSite.siteName} 栏目切换`}>
            {activeSite.channels.map(c => {
              const cnt = cachedByChannel.get(c.id) ?? 0;
              return (
                <button key={c.id} type="button" class="chip" aria-pressed={activeChannel === c.id ? 'true' : 'false'} onClick={() => chooseChannel(activeSite.siteId, c.id)}>
                  {c.columnName ?? c.name}
                  {cnt > 0 && <span class="chip-count">{cnt}</span>}
                </button>
              );
            })}
          </div>
        </Card>
      )}

      {activeChannel && backfillPanelOpen.value && (
        <BackfillPanel
          target={activeChannel}
          channelName={activeChannelName}
          liveCount={counts.listed}
          delistedCount={counts.delisted}
          canNet={canNet}
        />
      )}

      {activeChannel && channelItems.length > 0 && (
        <>
          <SearchField value={q} onInput={v => { query.value = v; }} placeholder={`在「${columnLabel(activeChannel, names)}」中搜索标题`} label="搜索本栏目通知" />
          <div class="ntoolbar">
            <div class="chips chips-scroll nchips" role="group" aria-label="筛选本栏目通知">
              {chip('all', '全部', counts.total)}
              {chip('listed', '官网在榜', counts.listed)}
              {chip('delisted', '已下架', counts.delisted)}
              {chip('unread', '未读', counts.unread)}
              {counts.matched > 0 && chip('matched', '订阅命中', counts.matched)}
            </div>
            <div class="ntoolbar-actions">
              <Button size="sm" variant="ghost" icon="check" disabled={counts.unread === 0} onClick={markAllRead}>
                全部已读
              </Button>
              <Button size="sm" variant="ghost" icon="swap" onClick={() => { sortDir.value = dir === 'desc' ? 'asc' : 'desc'; }}>
                {dir === 'desc' ? '最新在前' : '最早在前'}
              </Button>
            </div>
          </div>
        </>
      )}
      {body}
    </div>
  );
}

// ---------- 子页：详情 ----------
function DetailPage({ route }: PageProps) {
  const id = route?.params?.id ?? '';
  const st = state.value;
  const item = st.notices.find(n => n.id === id);
  const [d, setD] = useState<NoticeDetail | null>(null);
  const [err, setErr] = useState<Friendly | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!id) return;
    let dead = false;
    setErr(null);
    ctx.app.notices.detail(id).then(r => { if (!dead) setD(r); }, e => { if (!dead) setErr(classify(e)); });
    return () => { dead = true; };
  }, [id, tries]);
  useEffect(() => { if (err?.kind === 'session-expired') { setErr(null); setTries(t => t + 1); } }, [loginDone.value]);
  useEffect(() => { if (item && !item.read) { try { ctx.app.notices.markRead(id); } catch { /* 标记失败不影响阅读 */ } } }, [id]);
  const names = useMemo(() => new Map(channels().map(c => [c.id as string, c.name])), []);
  const n = d ?? item;
  if (!id || (!n && err)) return (
    <div class="page notices"><EmptyState icon="notices" title="找不到这条通知" actions={<Button onClick={() => pop()}>返回列表</Button>}>它可能已经从本机缓存中移除，刷新通知后再试。</EmptyState></div>
  );
  const url = n?.url ?? '';
  const archiveUrl = n?.archiveUrl ?? '';
  const copy = () => ctx.host.clipboard.write(url).then(() => toast('已复制链接', { kind: 'ok' }), fail);
  return (
    <div class="page notices ndetail">
      <header class="ndetail-head">
        {n ? <h1>{n.title}</h1> : <Skeleton h={28} w="80%" />}
        {n && (
          <div class="ndetail-meta">
            <Badge tone="accent">{names.get(n.source) ?? '学院通知'}</Badge>
            {n.pinned && <span class="pill-warn">置顶</span>}
            {n.listed === false && <span class="pill-warn">已从列表下架</span>}
            {n.origin === 'wayback' && <span class="pill-info">互联网档案馆</span>}
            {n.publishedAt && <time dateTime={n.publishedAt}>{n.publishedAt.replace('T', ' ').slice(0, 16)}</time>}
          </div>
        )}
        {(url || archiveUrl) && (
          <div class="ndetail-actions">
            {url && <Button size="sm" icon="external" onClick={() => void openUrl(url)}>打开原文</Button>}
            {archiveUrl && <Button size="sm" variant="secondary" icon="external" onClick={() => void openUrl(archiveUrl)}>查看档案馆快照</Button>}
            {url && <Button size="sm" variant="ghost" icon="copy" onClick={copy}>复制链接</Button>}
          </div>
        )}
      </header>
      {n?.listed === false && (
        <Banner kind="info" title={n.origin === 'wayback' ? '来自互联网档案馆快照' : '该通知已从官网列表下架'}>
          {n.origin === 'wayback'
            ? '原网站页面可能已被移除，当前正文取自 web.archive.org 历史快照。'
            : '该通知在官网列表页已不可见，但通过本机归档或历史直链仍可正常查看。'}
        </Banner>
      )}
      {err && (
        <Banner kind={err.kind === 'offline' ? 'offline' : 'error'} title={err.kind === 'session-expired' ? '登录已过期' : '正文没有读取成功'}
          action={err.kind === 'session-expired' ? { label: '重新登录', run: () => void openLogin({ reason: 'expired' }) } : { label: '重试', run: () => setTries(t => t + 1) }}>
          {err.text}{url ? ' 也可以「打开原文」在浏览器里查看。' : ''}
        </Banner>
      )}
      <Card class="ndetail-body" padded={false}>
        {d ? (d.html ? (
          <div class="card-pad">
            <SafeHtml html={d.html} images={d.images} title={'通知正文：' + d.title} loadImage={im => ctx.app.notices.image(im)} onLink={u => void openUrl(u)} />
          </div>
        ) : d.text ? (
          <div class="card-pad ntext">{d.text.split(/\n{2,}|\r?\n/).filter(Boolean).map((p, i) => <p key={i}>{p}</p>)}</div>
        ) : (
          <EmptyState compact icon="file" title="正文暂时无法显示" actions={url ? <Button icon="external" onClick={() => void openUrl(url)}>打开原文</Button> : undefined}>学校页面的正文没有可显示的内容。</EmptyState>
        )) : !err ? (
          <div class="card-pad stack" aria-busy="true" aria-label="正在读取正文">{[96, 88, 92, 60].map((w, i) => <Skeleton key={i} h={14} w={w + '%'} />)}</div>
        ) : null}
      </Card>
      {d && d.attachments.length > 0 && (
        <ListGroup header={`附件（${d.attachments.length}）`} class="natt">
          {d.attachments.map((a, i) => (
            <ListRow key={i} icon="file" title={a.name} value={extOf(a.name) ? <Badge>{extOf(a.name)}</Badge> : undefined}
              trailing={<Icon name="download" size="sm" />} onClick={() => void openUrl(a.url)} />
          ))}
        </ListGroup>
      )}
    </div>
  );
}

// ---------- 子页：关键词订阅 ----------
function ManagePage(_: PageProps) {
  const st = state.value;
  const [kw, setKw] = useState('');
  const [scope, setScope] = useState<'all' | 'current'>('all');
  const [kwErr, setKwErr] = useState('');
  const [adding, setAdding] = useState(false);
  const all = channels();
  const names = useMemo(() => new Map(all.map(c => [c.id as string, c.name])), [all]);
  const cur = selectedChannel.value;

  async function add() {
    const k = kw.trim();
    if (!k) { setKwErr('请输入关键词'); return; }
    if (k.length > 40) { setKwErr('关键词不超过 40 个字'); return; }
    setAdding(true); setKwErr('');
    try {
      const targetSources = scope === 'current' && cur ? [cur] : 'all';
      await ctx.app.notices.subscribe(k, targetSources);
      setKw('');
      toast(`已订阅「${k}」`, { kind: 'ok' });
    } catch (e) { setKwErr(classify(e).text); } finally { setAdding(false); }
  }
  async function remove(id: string) {
    const s = st.subscriptions.find(x => x.id === id);
    try {
      await ctx.app.notices.unsubscribe(id);
      if (s) toast(`已取消订阅「${s.keyword}」`, { action: { label: '撤销', run: () => void ctx.app.notices.subscribe(s.keyword, s.sources).catch(fail) } });
    } catch (e) { fail(e); }
  }
  const hits = (id: string) => st.notices.reduce((k, n) => k + (n.matched.includes(id) ? 1 : 0), 0);

  return (
    <div class="page notices nmanage">
      <PageHeader title="关键词订阅" subtitle="标题或栏目命中关键词时自动高亮标记" />
      <ListGroup header="添加关键词" footer="刷新与回溯时自动匹配。">
        {st.demo ? <div class="row-pad note">演示模式不能添加订阅；退出演示后可用。</div> : (
          <div class="nsub-form">
            <TextField id="nsub-kw" label="关键词" value={kw} onInput={v => { setKw(v); setKwErr(''); }} placeholder="例如：推免、奖学金" maxLength={40} error={kwErr || undefined} />
            {cur && (
              <Segmented
                label="适用栏目"
                size="sm"
                value={scope}
                onChange={v => setScope(v as 'all' | 'current')}
                options={[
                  { value: 'all' as const, label: '全部栏目' },
                  { value: 'current' as const, label: `仅 ${columnLabel(cur, names)}` },
                ]}
              />
            )}
            <Button variant="primary" icon="plus" loading={adding} onClick={() => void add()}>添加订阅</Button>
          </div>
        )}
      </ListGroup>
      <ListGroup header="我的订阅">
        {st.subscriptions.length === 0 && <div class="row-pad note">还没有关键词订阅。</div>}
        {st.subscriptions.map(s => (
          <div key={s.id} class="nchan">
            <span class="nchan-text"><span class="t-body">{s.keyword}</span><span class="note">{scopeText(s, names)} · 命中 {hits(s.id)} 条</span></span>
            <Button size="sm" variant="plain" onClick={() => { query.value = ''; filter.value = 'matched'; pop(); }} disabled={!hits(s.id)}>查看</Button>
            <IconButton icon="trash" size="sm" label={'取消订阅 ' + s.keyword} onClick={() => void remove(s.id)} />
          </div>
        ))}
      </ListGroup>
    </div>
  );
}

export default NoticesPage;
export const routes = { detail: DetailPage, manage: ManagePage };
