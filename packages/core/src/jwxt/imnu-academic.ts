import type { OfficialGpa } from '../api.ts';
import { finite } from '../grades/index.ts';
import { ParseError } from '../internal.ts';
import { cleanCourseName, stripHtml, type ImnuStudentProfile } from './imnu.ts';
import type { CompletionData, PlanCourse, PlanData, PlanNode } from './plan.ts';

export interface ImnuAcademicEndpoints {
  entry: string;
  profile: (xhid: string) => string;
  summary: (xhid: string) => string;
  tree: (xhid: string) => string;
}

/**
 * 内师大本科教务「学业进程」接口（`fasz=0` 按培养方案课组/课程性质分组）：
 * - `entry`：学生卡片页 HTML，含隐藏字段 `xhid`（与课表页 `xhid` 一致）
 * - `profile`：学生卡片基本信息（年级、院系、专业、班级）
 * - `summary`：学业情况总览（`yxzxf` 如 `"145.00/165.00"`、`hdzxf`）
 * - `tree`：学业进程课组树与课程明细（每节点含 `yqzdxf` / `hdxf` / `children` / `kcList`）
 */
export const IMNU_ACADEMIC: ImnuAcademicEndpoints = {
  entry: '/admin/xsd/xskp?fasz=0',
  profile: (xhid: string) => `/admin/xsd/xskp/xskp?fasz=0&xhid=${encodeURIComponent(xhid)}`,
  summary: (xhid: string) => `/admin/xsd/xskp/xyqk?fasz=0&xhid=${encodeURIComponent(xhid)}`,
  tree: (xhid: string) =>
    `/admin/xsd/xskp/xyjc?fasz=0&xhid=${encodeURIComponent(xhid)}&kc=&kkyx=&kclb=&kcxzcode=&kcsx=&kcgs=&wczt=&cjxnxq=&flag=1`,
};

interface RawImnuCourse {
  kcbh?: unknown;
  kcmc?: unknown;
  kkyx?: unknown;
  xf?: unknown;
  rpxf?: unknown;
  kclb?: unknown;
  kcxz?: unknown;
  zhcj?: unknown;
  jd?: unknown;
  xdxnxq?: unknown;
  cjxnxq?: unknown;
  wczt?: unknown;
}

interface RawImnuNode {
  nodeId?: unknown;
  nodeName?: unknown;
  parentId?: unknown;
  leafNode?: unknown;
  kcxz?: unknown;
  yqzdxf?: unknown;
  hdxf?: unknown;
  children?: unknown;
  kcList?: unknown;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function cleanField(raw: unknown): string {
  const text = stripHtml(raw);
  if (!text || /^[-—–]+$/.test(text)) return '';
  return text;
}

export function parseImnuXhid(html: string): string {
  return /(?:id|name)=["']xhid["'][^>]*value=["']([^"']+)["']/i.exec(html)?.[1]?.trim()
    ?? /value=["']([^"']+)["'][^>]*(?:id|name)=["']xhid["']/i.exec(html)?.[1]?.trim()
    ?? '';
}

function extractTree(payload: unknown): RawImnuNode[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ParseError('plan', '学业进程数据格式异常');
  }
  const obj = payload as { ret?: unknown; msg?: unknown; data?: unknown };
  if (obj.ret !== undefined && obj.ret !== 0 && obj.ret !== '0') {
    throw new ParseError('plan', cleanField(obj.msg) || '教务未返回学业进程数据');
  }
  if (!Array.isArray(obj.data)) {
    throw new ParseError('plan', '学业进程课组树缺失');
  }
  return obj.data as RawImnuNode[];
}

function walkTree(rawNodes: RawImnuNode[]): {
  nodes: PlanNode[];
  courses: PlanCourse[];
  rootRequiredSum: number;
  rootEarnedSum: number;
} {
  const nodes: PlanNode[] = [];
  const courses: PlanCourse[] = [];
  const seenNodes = new Set<string>();
  const seenCourses = new Set<string>();
  let rootRequiredSum = 0;
  let rootEarnedSum = 0;

  function visit(node: RawImnuNode, parentCode: string): number {
    const code = cleanField(node.nodeId);
    if (!code || seenNodes.has(code)) return 0;
    const rawChildren = Array.isArray(node.children) ? (node.children as RawImnuNode[]) : [];
    const rawCourses = Array.isArray(node.kcList) ? (node.kcList as RawImnuCourse[]) : [];
    // fasz=0 下计划外课程已归入对应通识选修节点，nodeId=0 为空壳时跳过，避免重复计数
    if (code === '0' && !rawChildren.length && !rawCourses.length) return 0;

    seenNodes.add(code);
    const name = cleanField(node.nodeName) || code;
    const required = finite(node.yqzdxf);
    const ownEarned = finite(node.hdxf);
    const nature = cleanField(node.kcxz) || name;

    const index = nodes.length;
    nodes.push({ code, name, parent: parentCode, required, earned: ownEarned, nature });

    let childrenEarned = 0;
    for (const child of rawChildren) {
      if (child && typeof child === 'object') childrenEarned += visit(child, code);
    }

    // 与内师大官方前端 calculateNodeProp 一致：非叶子节点汇总子节点的教务原始 hdxf
    const earned = !node.leafNode && rawChildren.length > 0
      ? round2(childrenEarned + (ownEarned ?? 0))
      : ownEarned;
    nodes[index]!.earned = earned;

    if (!parentCode) {
      rootRequiredSum = round2(rootRequiredSum + (required ?? 0));
      rootEarnedSum = round2(rootEarnedSum + (earned ?? 0));
    }

    for (const row of rawCourses) {
      if (!row || typeof row !== 'object') continue;
      const courseCode = cleanField(row.kcbh);
      const courseName = cleanCourseName(row.kcmc);
      if (!courseCode && !courseName) continue;
      const key = JSON.stringify([courseCode || courseName, code]);
      if (seenCourses.has(key)) continue;
      seenCourses.add(key);

      const credit = finite(row.xf) ?? finite(row.rpxf) ?? 0;
      const score = cleanField(row.zhcj);
      const term = score ? cleanField(row.cjxnxq) : '';
      courses.push({
        code: courseCode,
        name: courseName,
        credit,
        hours: '',
        nature: cleanField(row.kcxz) || nature,
        category: cleanField(row.kclb),
        term,
        examType: '',
        dept: cleanField(row.kkyx),
        group: name,
        groupCode: code,
        substituteFrom: '',
        substituteTo: '',
        score,
        point: cleanField(row.jd),
        statusRaw: cleanField(row.wczt),
        selected: '',
      });
    }

    return earned ?? 0;
  }

  for (const node of rawNodes) {
    if (node && typeof node === 'object') visit(node, '');
  }
  return { nodes, courses, rootRequiredSum, rootEarnedSum };
}

function parseCreditPair(raw: unknown): { earned: number; required: number } | null {
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*\/\s*([0-9]+(?:\.[0-9]+)?)\s*$/.exec(String(raw ?? ''));
  if (!m) return null;
  const earned = finite(m[1]);
  const required = finite(m[2]);
  if (earned === null || required === null) return null;
  return { earned: round2(earned), required: round2(required) };
}

function formatPlanName(profile?: ImnuStudentProfile): string {
  const major = profile?.major?.trim();
  if (major && profile?.cohort) return `${profile.cohort}级 ${major}培养方案`;
  if (major) return `${major}培养方案`;
  return '';
}

export function parseImnuCompletion(
  summaryPayload: unknown,
  treePayload: unknown,
  fetchedAt: string,
  profile?: ImnuStudentProfile,
): CompletionData {
  const { nodes, rootRequiredSum, rootEarnedSum } = walkTree(extractTree(treePayload));
  const summaryData = summaryPayload && typeof summaryPayload === 'object' && !Array.isArray(summaryPayload)
    ? ((summaryPayload as { data?: Record<string, unknown> }).data ?? (summaryPayload as Record<string, unknown>))
    : null;
  const pair = parseCreditPair(summaryData?.yxzxf);
  const totalEarned = pair?.earned ?? finite(summaryData?.hdzxf) ?? rootEarnedSum;
  const totalRequired = pair?.required ?? rootRequiredSum;
  return {
    plan: formatPlanName(profile),
    totalRequired: round2(totalRequired),
    totalEarned: round2(totalEarned),
    groups: nodes,
    fetchedAt,
  };
}

export function parseImnuPlan(treePayload: unknown, fetchedAt: string): PlanData {
  const { nodes, courses } = walkTree(extractTree(treePayload));
  return { courses, nodes, fetchedAt };
}

export function parseImnuOfficialGpa(summaryPayload: unknown, fetchedAt: string): OfficialGpa {
  const data = summaryPayload && typeof summaryPayload === 'object' && !Array.isArray(summaryPayload)
    ? ((summaryPayload as { data?: Record<string, unknown> }).data ?? (summaryPayload as Record<string, unknown>))
    : null;
  const items: OfficialGpa['items'] = [];
  const push = (key: string, label: string, raw: unknown) => {
    const value = cleanField(raw);
    if (value) items.push({ key, label, value });
  };
  push('GPA', 'GPA', data?.gpa);
  push('GPAZYPM', 'GPA 专业排名', data?.gpazypm);
  push('XWJD', '学位绩点', data?.xwjd);
  push('XWJDPM', '学位绩点排名', data?.xwjdpm);
  return { source: 'official', items, fetchedAt };
}
