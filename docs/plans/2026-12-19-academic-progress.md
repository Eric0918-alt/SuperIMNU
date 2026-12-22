# 学业进程与培养方案功能 · 实施方案

## 背景与目标

内师大本科教务（`jwxt.imnu.edu.cn`）自带「学业进程」页面。SuperIMNU 从 Atlas 继承了完整的学业页 UI 和数据管线，但目前处于停用状态：

- `packages/ui/src/app/tabs.tsx`：`academic` 不在 `ENABLED_TABS` 中，页面被隐藏。
- `packages/core/src/jwxt/index.ts`：`completion()` / `plan()` 返回空壳，但仍参与全量同步（`packages/core/src/state.ts` 中的 `moduleIds`），每次同步都会写入一份「0 / 0」的假数据。
- 学业页里还残留吉大的「请教务重新计算」功能（`packages/core/src/academic/index.ts` 硬编码了 `iedu.jlu.edu.cn`），以及一张「教务官方绩点」卡片（数据实际是本地从成绩回推的）。
- `packages/core/src/jwxt/plan-view.ts` 的 `renderCompletion` 会用本地成绩和课表补算课程状态，还会把课表里有、方案里没有的课塞进「其他课程」。

目标：参考教务「学业进程」的思路，提供**学分总览 + 课组进度树 + 课程状态筛选**，数据**只取教务原始值**。分两期交付。

## 已确认的决策

| # | 问题 | 决定 |
| --- | --- | --- |
| 1 | 接口样本 | 暂不抓包。先按通用结构做，接口解析留空待定 |
| 2 | 页面内容 | 只保留：学分总览 + 课组进度树 + 课程状态筛选 |
| 3 | 数据口径 | 只显示教务原始数据，缺什么就空着（不用成绩/课表补算） |
| 4 | 多余功能 | 移除「教务官方绩点」卡片和「请教务重新计算」菜单；保留「从教务更新」和「在教务网站查看」 |
| 5 | 导航位置 | 课表 ⌘1 / 成绩 ⌘2 / 考试 ⌘3 / **学业 ⌘4** / 通知 ⌘5 / 更多 ⌘6 |
| 6 | 同步时机 | 每次全量同步（⌘R / 启动）都拉取学业数据 |
| 7 | 分期 | 第一期：UI 清理、导航、同步管线、演示数据；正式构建中仍隐藏。第二期：拿到抓包后写解析器并正式上线 |

---

## 第一期：改动清单

1. **功能开关与同步收口**
   - 新增 `packages/core/src/academic/ready.ts`（`ACADEMIC_READY = false`），由 `packages/core/src/index.ts` 导出。
   - `packages/core/src/app.ts`：`ACADEMIC_READY === false` 时 `sync.all()` 跳过 `completion` 与 `plan`，`sync.module('completion' | 'plan')` 返回 `{ status: 'idle', at: null }`；加载存档时清理历史遗留空壳 `completion`（`plan === '' && groups.length === 0`）；移除 `createAcademicModule` 懒加载，`academic.recalculate` / `academic.job` 抛不支持错误。
   - 删除 `packages/core/src/academic/index.ts` 及 `packages/core/src/net/emap-policy.ts` 中不再使用的 `academicRecalculate`。
2. **只取教务原始数据（raw 模式）**
   - `packages/core/src/jwxt/plan-matching.ts` 新增 `rawPlanCourses(courses)`。
   - `packages/core/src/jwxt/plan-view.ts` 的 `renderCompletion` 增加 `mode?: 'raw' | 'merged'`（默认 `'raw'`），raw 模式下不做成绩/课表推断、不追加课表课程、不用子课程学分覆盖课组 `earned`。
3. **内师大解析器骨架**
   - 新增 `packages/core/src/jwxt/imnu-academic.ts`（定义 `IMNU_ACADEMIC` 与 `parseImnuCompletion` / `parseImnuPlan` 占位）。
   - `packages/core/src/jwxt/index.ts` 中 `completion()` / `plan()` 接入骨架函数。
4. **UI 精简与动态导航**
   - `packages/ui/src/app/tabs.tsx`：启用 `academic`（位于 `exams` 之后），`TABS` 改为 `computed`，按 `ACADEMIC_READY || __SJ_DEV__ || state.value.demo` 动态控制学业页可见性。
   - `packages/ui/src/app/Shell.tsx` / `keys.ts` / `pages/more/index.tsx`：消费动态 `TABS`，动态映射快捷键并拦截不可见 tab 跳转；退出演示时自动切回 `schedule`。
   - `packages/ui/src/pages/academic/`：移除重算任务与「教务官方绩点」卡片，空状态按是否就绪分别提示，空课程状态显示「—」且不计入筛选计数，文案统一改为 `SuperIMNU`。
   - `packages/ui/src/fake/index.ts`：清理重算 mock 与 `FakeKnobs.academic`。
   - 第一期 `apps/apple/macOS/DesktopController.swift` 顶部原生菜单暂保持 5 项，避免正式版快捷键错位。
5. **内师大演示数据**
   - 更新 `packages/core/src/demo/data.ts` 与 `packages/core/src/demo/index.ts`，按内师大课组结构提供课程并直接写入五种状态（已修 / 在修 / 未修 / 未通过 / 空状态），统一走 `mode: 'raw'`。

---

## 第二期：拿到抓包后（概要）

1. 将内师大教务「学业进程」请求与响应样本（打码后）放入 `captures/`。
2. 填写 `packages/core/src/jwxt/imnu-academic.ts` 的端点与解析实现。
3. 新增 `packages/core/test/imnu-academic.test.ts` 快照单测。
4. 将 `ACADEMIC_READY` 设为 `true`，更新 `apps/apple/macOS/DesktopController.swift` 为 6 项导航菜单与 `README.md` 快捷键表。
