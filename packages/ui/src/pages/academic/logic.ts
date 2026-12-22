// 学业页纯逻辑：课组进度与课程状态筛选。
import type { Completion, CompletionGroup } from '../../types.ts';

export const ratio = (earned: number, required: number) => (required > 0 ? Math.max(0, Math.min(1, earned / required)) : earned > 0 ? 1 : 0);
/** 学分数显示：整数不带小数，其余保留到 0.5 精度的原样（最多 2 位）。 */
export const credit = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

export type CourseFilter = 'all' | '已修' | '在修' | '未修' | '未通过';
/** 课组（含子课组）里符合筛选的课程数。 */
export function countCourses(g: CompletionGroup, f: CourseFilter): number {
  let n = 0;
  for (const c of g.courses) if (f === 'all' || c.status === f) n++;
  for (const ch of g.children) n += countCourses(ch, f);
  return n;
}
/** 全部课组的状态统计（用于筛选器上的数字）；空状态课程不计入筛选计数。 */
export function statusCounts(groups: CompletionGroup[]): Record<CourseFilter, number> {
  const out: Record<CourseFilter, number> = { all: 0, 已修: 0, 在修: 0, 未修: 0, 未通过: 0 };
  const walk = (g: CompletionGroup) => {
    for (const c of g.courses) {
      if (!c.status || c.status === 'all' || !(c.status in out)) continue;
      out.all++;
      out[c.status as CourseFilter]++;
    }
    g.children.forEach(walk);
  };
  groups.forEach(walk);
  return out;
}
/** 全部课组（含子课组）的 code。 */
export function allCodes(groups: CompletionGroup[]): string[] {
  const out: string[] = [];
  const walk = (g: CompletionGroup) => { out.push(g.code); g.children.forEach(walk); };
  groups.forEach(walk);
  return out;
}
/** 课组还差的学分（已满足为 0）。 */
export const remaining = (g: Pick<CompletionGroup, 'required' | 'earned'>) => Math.max(0, Math.round((g.required - g.earned) * 100) / 100);

const round2 = (n: number) => Math.round(n * 100) / 100;

/** 按一级课组封顶计算有效毕业学分（单组超修不抵扣其他课组）；无应修课组时回退到 totalEarned。 */
export function completionSummary(c: Pick<Completion, 'totalRequired' | 'totalEarned' | 'groups'>) {
  const hasRequired = c.groups.some(g => g.required > 0);
  const effectiveEarned = hasRequired
    ? round2(c.groups.reduce((sum, g) => sum + (g.required > 0 ? Math.min(g.earned, g.required) : 0), 0))
    : round2(c.totalEarned);
  const left = Math.max(0, round2(c.totalRequired - effectiveEarned));
  const extra = Math.max(0, round2(c.totalEarned - effectiveEarned));
  return { effectiveEarned, left, extra, pct: ratio(effectiveEarned, c.totalRequired) };
}
