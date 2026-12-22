// 学业页纯逻辑：课组统计、空状态忽略与学分进度。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allCodes, completionSummary, countCourses, credit, ratio, remaining, statusCounts } from '../../src/pages/academic/logic.ts';
import { COMPLETION_GROUPS } from '../../src/fake/data.ts';
import type { CompletionGroup } from '../../src/types.ts';

test('课组统计与进度', () => {
  const counts = statusCounts(COMPLETION_GROUPS);
  assert.equal(counts.all, counts.已修 + counts.在修 + counts.未修 + counts.未通过);
  assert.ok(counts.未通过 >= 1 && counts.在修 >= 1);
  const sel = COMPLETION_GROUPS.find(g => g.children.length)!;
  assert.equal(countCourses(sel, 'all'), sel.children.reduce((s, c) => s + c.courses.length, 0) + sel.courses.length);
  assert.equal(countCourses(sel, '未通过'), 0);
  assert.ok(allCodes(COMPLETION_GROUPS).includes(sel.children[0]!.code), '含子课组');
  assert.deepEqual([ratio(5, 10), ratio(12, 10), ratio(0, 0), ratio(2, 0)], [0.5, 1, 0, 1]);
  assert.deepEqual([remaining({ required: 10, earned: 7.5 }), remaining({ required: 10, earned: 12 })], [2.5, 0]);
  assert.deepEqual([credit(3), credit(2.5), credit(1 / 3)], ['3', '2.5', '0.33']);
});

test('空状态课程不计入筛选计数，全部为空状态时 all 为 0', () => {
  const mixed: CompletionGroup[] = [{
    code: 'G1', name: '专业选修', required: 10, earned: 4, inProgress: 0, children: [],
    courses: [
      { code: 'C1', name: '线性代数', credit: 3, status: '已修' },
      { code: 'C2', name: '专业前沿讲座', credit: 1, status: '' },
      { code: 'C3', name: '复变函数', credit: 2, status: '未修' },
    ],
  }];
  assert.deepEqual(statusCounts(mixed), { all: 2, 已修: 1, 在修: 0, 未修: 1, 未通过: 0 });
  assert.equal(countCourses(mixed[0]!, 'all'), 3, '「全部」视图仍显示含空状态的全部课程');
  assert.equal(countCourses(mixed[0]!, '已修'), 1);

  const allBlank: CompletionGroup[] = [{
    code: 'G2', name: '实践环节', required: 6, earned: 0, inProgress: 0, children: [],
    courses: [{ code: 'P1', name: '毕业论文', credit: 6, status: '' }],
  }];
  assert.deepEqual(statusCounts(allBlank), { all: 0, 已修: 0, 在修: 0, 未修: 0, 未通过: 0 });
});

test('completionSummary：按一级课组封顶计算有效学分，超修不抵扣其他课组', () => {
  const g = (code: string, required: number, earned: number): CompletionGroup => ({
    code, name: code, required, earned, inProgress: 0, children: [], courses: [],
  });
  const capped = completionSummary({
    totalRequired: 165,
    totalEarned: 145,
    groups: [
      g('公共必修（外语）', 8, 8),
      g('专业必修', 43, 43),
      g('综合创新实践', 2, 0),
      g('教师教育必修', 14, 14),
      g('公共必修（其他）', 41, 39),
      g('教师教育选修', 3, 2),
      g('通识选修', 8, 20),
      g('专业选修', 15, 11),
      g('基础实践', 1, 1),
      g('专业实践', 30, 7),
    ],
  });
  assert.equal(capped.effectiveEarned, 133);
  assert.equal(capped.left, 32);
  assert.equal(capped.extra, 12);
  assert.equal(Math.round(capped.pct * 100), 81);

  const plain = completionSummary({
    totalRequired: 160,
    totalEarned: 66,
    groups: [g('必修', 100, 50), g('选修', 60, 16)],
  });
  assert.deepEqual([plain.effectiveEarned, plain.left, plain.extra], [66, 94, 0]);

  const fallback = completionSummary({ totalRequired: 165, totalEarned: 50, groups: [] });
  assert.deepEqual([fallback.effectiveEarned, fallback.left, fallback.extra], [50, 115, 0]);
});
