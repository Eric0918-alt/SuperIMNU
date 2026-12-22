// 学业页：学分总览、培养方案课组进度树、课程状态筛选（已修/在修/未修/未通过）、从教务更新与教务直达。
import { useMemo, useState } from 'preact/hooks';
import { state, ctx } from '../../app/context.ts';
import { goTab } from '../../app/nav.ts';
import { toast, errorText } from '../../app/toast.ts';
import { hm, monthDay } from '../../app/time.ts';
import { ACADEMIC_READY, type PageProps } from '../../app/tabs.tsx';
import type { CompletionGroup, ModuleId } from '../../types.ts';
import { PageHeader, IconButton, Button, Card, EmptyState, Skeleton, Badge, Progress, Icon, Segmented, openMenu } from '../../components/index.ts';
import { SyncBanner } from '../_shared/SyncBanner.tsx';
import { allCodes, completionSummary, countCourses, credit, ratio, remaining, statusCounts, type CourseFilter } from './logic.ts';

const ACADEMIC_MODULES: ModuleId[] = ['completion', 'plan', 'officialGpa'];
async function refresh() {
  if (!ACADEMIC_READY && !state.peek().demo) {
    toast('学业进程接口尚未接入');
    return;
  }
  const r = await Promise.all(ACADEMIC_MODULES.map(m => ctx.app.sync.module(m).catch(e => ({ status: 'error' as const, at: null, error: { code: 'internal' as const, message: errorText(e) } }))));
  const bad = r.find(s => s.status === 'error');
  toast(bad ? (bad.error?.message ?? '更新没有完成，已保留原有数据') : '已从教务更新学业数据', { kind: bad ? 'error' : 'ok' });
}

async function openJwxt() {
  try { const { url } = await ctx.app.campus.jump('jwxt'); await ctx.host.open.url(url); }
  catch (e) { toast(errorText(e, '打不开教务网站，请在浏览器里访问本科教务'), { kind: 'error' }); }
}

function GroupRow({ g, depth, filter, open, toggle }: { g: CompletionGroup; depth: number; filter: CourseFilter; open: Set<string>; toggle(code: string): void }) {
  const isOpen = open.has(g.code), left = remaining(g), done = g.required > 0 && left === 0;
  const shown = countCourses(g, filter);
  if (filter !== 'all' && !shown) return null;
  const id = 'acg-' + g.code;
  const hasBody = g.children.length > 0 || g.courses.length > 0;
  const Head = hasBody ? 'button' : 'div'; // 没有明细的课组不是可点的按钮
  return (
    <li class="ac-group" data-depth={depth}>
      <Head class="ac-group-head" {...(hasBody ? { type: 'button', 'aria-expanded': isOpen ? 'true' : 'false', 'aria-controls': id, onClick: () => toggle(g.code) } : {})}>
        {hasBody ? <Icon name="chevron-right" size="sm" class="ac-chev" /> : <span class="ac-chev-pad" />}
        <span class="ac-group-main">
          <span class="ac-group-name">{g.name}</span>
          <Progress value={ratio(g.earned, g.required)} label={`${g.name}完成进度`} />
        </span>
        <span class="ac-group-num num">
          <span class="ac-earned">{credit(g.earned)}<span class="ink3"> / {credit(g.required)}</span></span>
          <span class={'t-caption ' + (done ? 'ac-ok' : 'ink3')}>{done ? '已满足' : g.required > 0 ? `差 ${credit(left)}` : ''}{g.inProgress > 0 ? ` · 在修 ${credit(g.inProgress)}` : ''}</span>
        </span>
      </Head>
      {isOpen && hasBody && (
        <div class="ac-group-body" id={id}>
          {g.children.length > 0 && <ul class="ac-groups">{g.children.map(ch => <GroupRow key={ch.code} g={ch} depth={Math.min(depth + 1, 4)} filter={filter} open={open} toggle={toggle} />)}</ul>}
          {g.courses.length > 0 && (
            <ul class="ac-courses">
              {g.courses.filter(c => filter === 'all' || c.status === filter).map(c => (
                <li class="ac-course" key={c.code + c.name}>
                  <Badge tone={c.status === '已修' ? 'ok' : c.status === '在修' ? 'accent' : c.status === '未通过' ? 'bad' : 'neutral'}>{c.status || '—'}</Badge>
                  <span class="ac-course-name">{c.name}<span class="t-caption ink3">{c.code ? ' ' + c.code : ''}{c.score && c.term ? ' · ' + c.term : ''}</span></span>
                  <span class="ac-course-num num t-footnote">
                    {c.score ? <span class={c.status === '未通过' ? 'bad' : ''}>{c.score}</span> : null}
                    {c.point ? <span class="ink2">绩点 {c.point}</span> : null}
                    <span class="ink3">{credit(c.credit)} 学分</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

function Loading() {
  return (
    <div aria-busy="true" aria-label="正在加载学业数据">
      <Card class="ac-sum"><Skeleton w={140} h={14} /><Skeleton w={200} h={34} /><Skeleton h={6} /></Card>
    </div>
  );
}

function Body() {
  const st = state.value, c = st.completion, og = st.officialGpa;
  const [filter, setFilter] = useState<CourseFilter>('all');
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  // UI4-P3-7：筛选时默认展开全部课组（直接看到符合的课程），但用户仍可逐个收起——另记一份「筛选时手动收起」的集合，换筛选时清空
  const [closedF, setClosedF] = useState<Set<string>>(() => new Set());
  const counts = useMemo(() => (c ? statusCounts(c.groups) : null), [c]);
  const allOpen = useMemo(() => new Set(c ? allCodes(c.groups) : []), [c]);
  const filteredOpen = useMemo(() => new Set([...allOpen].filter(k => !closedF.has(k))), [allOpen, closedF]);
  const flip = (s: Set<string>, code: string) => { const n = new Set(s); if (n.has(code)) n.delete(code); else n.add(code); return n; };
  const toggle = (code: string) => (filter === 'all' ? setOpen(s => flip(s, code)) : setClosedF(s => flip(s, code)));
  const pickFilter = (v: CourseFilter) => { setFilter(v); setClosedF(new Set()); };
  const running = ACADEMIC_MODULES.some(m => st.sync[m].status === 'running');
  const errs = ACADEMIC_MODULES.map(m => st.sync[m].status === 'error' ? st.sync[m].error : undefined).filter(e => e !== undefined);
  const sum = c ? completionSummary(c) : null;
  const inProgress = c ? c.groups.reduce((s, g) => s + g.inProgress, 0) : 0;
  const canRefresh = ACADEMIC_READY && !!st.account && !st.demo;

  const more = async (el: Element) => {
    const v = await openMenu(el, [
      { value: 'refresh', label: '从教务更新', icon: 'sync', disabled: running || !canRefresh, ...(!ACADEMIC_READY && !st.demo ? { hint: '接口尚未接入' } : st.demo ? { hint: '演示模式不可用' } : {}) },
      { value: 'jwxt', label: '在教务网站查看', icon: 'external' },
    ], '学业操作');
    if (v === 'refresh') void refresh();
    else if (v === 'jwxt') void openJwxt();
  };

  const subtitle = c ? <>{c.plan || '培养方案'} · {monthDay(c.fetchedAt)} {hm(c.fetchedAt)}</> : undefined;
  return (
    <div class="page academic">
      <PageHeader title="学业" subtitle={subtitle} actions={st.account || st.demo ? <>
        <IconButton icon="sync" label={running ? '正在从教务更新' : '从教务更新'} disabled={running || !canRefresh} onClick={() => void refresh()} />
        <IconButton icon="dots" label="更多学业操作" onClick={e => more(e.currentTarget as Element)} />
      </> : undefined} />
      <SyncBanner errors={errs} what="学业数据" hasData={!!c} retry={() => void refresh()} />
      {!c && running ? <Loading /> : !c ? (
        <Card>
          {!ACADEMIC_READY && !st.demo ? (
            <EmptyState icon="academic" title="学业进程功能即将上线"
              actions={<Button variant="secondary" icon="external" onClick={() => void openJwxt()}>在教务网站查看</Button>}>
              SuperIMNU 正在接入内蒙古师范大学本科教务「学业进程」接口，完成后可在此查看培养方案与学分进度。
            </EmptyState>
          ) : (
            <EmptyState icon="academic" title="还没有学业数据"
              actions={st.account ? <Button variant="primary" icon="sync" onClick={() => void refresh()}>从教务更新</Button> : <Button variant="primary" icon="user" onClick={() => goTab('more')}>去登录</Button>}>
              {st.account ? '点「从教务更新」读取学业进程。' : '登录后可以查看培养方案完成情况与学业进程。'}
            </EmptyState>
          )}
        </Card>
      ) : (
        <>
          <Card class="ac-sum" label="学业完成情况">
            <div class="ac-sum-head">
              <div>
                <p class="t-footnote ink2">{sum!.extra > 0 ? '有效学分 / 毕业要求' : '已修学分 / 毕业要求'}</p>
                <p class="ac-sum-big num"><span>{credit(sum!.effectiveEarned)}</span><span class="ink3"> / {credit(c.totalRequired)}</span></p>
              </div>
              <div class="ac-sum-side">
                {sum!.left === 0 && c.totalRequired > 0 ? <Badge tone="ok">已满足毕业学分</Badge> : <Badge tone="neutral">还差 {credit(sum!.left)} 学分</Badge>}
                <span class="ac-ring" style={{ '--p': sum!.pct * 100 + '%' }} aria-hidden="true"><span class="num">{Math.round(sum!.pct * 100)}%</span></span>
              </div>
            </div>
            <div class="ac-sum-prog">
              <Progress value={sum!.pct} label="毕业学分完成进度" />
              {inProgress > 0 && <span class="t-caption ink3 num ac-inprog">在修 {credit(inProgress)} 学分</span>}
            </div>
            {sum!.extra > 0 && (
              <p class="t-caption ink3 num ac-sum-note">累计已获 {credit(c.totalEarned)} 学分（含超修 {credit(sum!.extra)} 学分，不抵扣其他课组）</p>
            )}
          </Card>
          {og && og.items.length > 0 && (
            <Card class="ac-ogpa" label="教务绩点与排名">
              <div class="ac-card-head"><h2 class="t-title3">绩点与排名</h2><Badge tone="neutral">教务原始</Badge></div>
              <dl class="ac-ogpa-grid">
                {og.items.map(it => (
                  <div class="ac-ogpa-item" key={it.key}>
                    <dt class="t-footnote ink2">{it.label}</dt>
                    <dd class="num">{it.value}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          )}
          <section class="ac-tree" aria-labelledby="ac-tree-h">
            <div class="ac-tree-head">
              <h2 id="ac-tree-h" class="t-title3">培养方案课组</h2>
              {counts && counts.all > 0 && (
                <Segmented<CourseFilter> size="sm" label="按课程状态筛选" value={filter} onChange={pickFilter}
                  options={[{ value: 'all', label: '全部' }, { value: '已修', label: `已修 ${counts.已修}` }, { value: '在修', label: `在修 ${counts.在修}` }, { value: '未修', label: `未修 ${counts.未修}` }, { value: '未通过', label: `未通过 ${counts.未通过}` }]} />
              )}
            </div>
            {c.groups.length ? (
              <ul class="ac-groups card">{c.groups.map(g => <GroupRow key={g.code} g={g} depth={0} filter={filter} open={filter === 'all' ? open : filteredOpen} toggle={toggle} />)}</ul>
            ) : <p class="t-callout ink2">暂无课组明细，可点「从教务更新」重试。</p>}
            {filter !== 'all' && counts && !counts[filter] && <p class="t-callout ink2 ac-none" role="status">没有「{filter}」的课程。</p>}
          </section>
        </>
      )}
    </div>
  );
}

/** Shell 每次切 tab 都会重渲染所有已访问的页面；固定返回同一个 vnode 让 Preact 跳过，Body 只随自己读的 signal 更新。 */
export default function AcademicPage(_: PageProps) {
  return useMemo(() => <Body />, []);
}
