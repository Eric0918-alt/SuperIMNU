# 「计算机科学技术学院绩点计算」规则接入与教务专业/年级自动匹配方案

## Goal Description

在 SuperIMNU 的成绩与绩点计算模块中，完整接入《计算机科学技术学院各专业本科生学士学位授予说明》的课程绩点换算与平均学分绩点规则（规则名称：**`计算机科学技术学院绩点计算`**，规则 ID：**`imnu-cs`**），并在同步教务数据时自动从内蒙古师范大学超星教务系统（`jwxt.imnu.edu.cn`）获取学生的**专业**与**年级**，当识别为计算机科学技术学院四个本科专业时自动启用该规则并按对应年级分档计算。

> [!NOTE]
> 遵循仓库 [AGENTS.md](file:///Users/ericlv/SuperIMNU/AGENTS.md) 规范，本方案经你确认批准后，执行第一步将同步归档至 `docs/plans/2026-12-15-cs-college-gpa-rule.md`（不覆盖仓库根目录历史 `implementation_plan.md`），并在本地编译安装时严格使用 `./apps/apple/scripts/install-macos.sh --open`（固定证书 `SuperIMNU Local Sign`）以保留钥匙串加密数据。

---

## 规则细则梳理（对照官方文件图片）

### 1. 适用专业与学位授予必修课绩点要求

| 专业 | 授予学位 | 2022–2023 级必修课绩点要求 | 2024–2025 级必修课绩点要求 |
| --- | --- | --- | --- |
| 计算机科学与技术 | 工学 | `≥ 1.9` | `≥ 2.3` |
| 网络工程 | 工学 | `≥ 1.9` | `≥ 2.3` |
| 软件工程 | 工学 | `≥ 1.9` | `≥ 2.3` |
| 数据科学与大数据技术 | 工学 | `≥ 1.9` | `≥ 2.3` |

### 2. 分年级单科绩点换算口径

- **2022–2023 级（4.5 分制 · 0.5 阶梯分段）**：
  - 百分制：`95–100 → 4.5`、`90–94 → 4.0`、`85–89 → 3.5`、`80–84 → 3.0`、`75–79 → 2.5`、`70–74 → 2.0`、`65–69 → 1.5`、`60–64 → 1.0`、`score < 60 (<=59) → 0`。
  - 五级制兼容：`优 / 优秀 → 4.5`、`良 / 良好 → 3.5`、`中 / 中等 → 2.5`、`及格 → 1.5`、`不及格 → 0`。
- **2024–2025 级（5.0 分制 · 0.1 线性递增 + 五级制 + 二级制）**：
  - **百分制**：`score < 60 → 0`；`score >= 60` 时按「60 分获 1.0，每增加 1 分增加 0.1」计算：
    $$\text{课程绩点} = 1.0 + (\text{课程分数} - 60) \times 0.1 = \frac{\text{课程分数} - 50}{10}$$
    （采用整数缩放 `Math.round((Math.min(100, score) - 50) * 10) / 100` 消除二进制浮点误差；`90–100 → 4.0–5.0`，`80–89 → 3.0–3.9`，`70–79 → 2.0–2.9`，`60–69 → 1.0–1.9`）。
  - **五级制**：`优 / 优秀 → 4.5`、`良 / 良好 → 3.5`、`中 / 中等 → 2.5`、`及格 → 1.5`、`不及格 → 0`。
  - **二级制**：`合格 / 通过 → 3.0`、`不合格 / 不通过 / 未通过 → 0`。
- **平均学分绩点公式**：
  $$\text{平均学分绩点} = \frac{\sum (\text{课程学分} \times \text{课程绩点})}{\sum \text{课程学分}}$$

---

## User Review Required

> [!IMPORTANT]
> **二级制（合格/不合格）底层排除逻辑修正**：
> 现有核心 [grades/index.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/grades/index.ts#L192) 与前端预览 [grades/logic.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/grades/logic.ts#L110) 会将所有 `grade.passFail === true`（含 `合格` / `不合格`）的课程直接标记为 `'pass-fail'` 排除，不调用 `rules.pointOf`。
> 本方案将改为：**当所选规则对 `passFail` 课程返回非空绩点时（如 `计算机科学技术学院绩点计算` 下 2024–2025 级的 `合格 = 3.0`、`不合格 = 0`），该课程正常计入平均学分绩点的学分与绩点**（因其无百分制数值分数，仅不计入「加权平均分」），单科行正常展示 `绩点 3.0` / `绩点 0.0`。而在 `教务单科绩点` 或未定义二级制绩点的规则下，保持原有排除逻辑不变。

> [!NOTE]
> **默认规则迁移为 `auto`（自动匹配）**：
> 现有 [state.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/state.ts#L31) 默认 `gpaRule` 为 `'reported'`。升级后，对于从未手动修改过 `gpaRule`（即 `!saved.edited?.includes('gpaRule')`）的本地档案，自动平滑升级为 `'auto'`：
> - 若教务同步识别出属于计算机科学技术学院上述 4 个专业 → 自动启用 **`计算机科学技术学院绩点计算`** 并按年级计算；
> - 若为其他学院/专业或未识别出专业 → 自动回退为 **`教务单科绩点`**，对非本院用户零干扰。

---

## 已确认决策（定稿）

1. **专业名称匹配**：忽略括号后缀（如 `（师范）`、`（蒙授）` 等培养方向），四个基础专业（`计算机科学与技术`、`网络工程`、`软件工程`、`数据科学与大数据技术`）的所有方向均自动适用本规则。
2. **年级边界映射**：`≤ 2023 级` 统一适用 2022–2023 级 4.5 分制 0.5 阶梯换算；`≥ 2024 级` 统一适用 2024–2025 级 5.0 分制线性换算（含五级制与二级制）。
3. **2022–2023 级二级制（合格/不合格）口径**：优先读取教务系统给出的单科绩点 `reportedPoint`（`jd`）；若教务未给（或离线导入缺失），则按传统通过制不计入 GPA。
4. **学士学位必修课绩点提示**：启用本规则时，在成绩页汇总卡底部实时展示「必修课平均学分绩点 X.XXX（工学学士学位要求 ≥ 1.9 / 2.3，已达标 / 未达标）」。

---

## Architecture & Data Flow

```mermaid
flowchart LR
  subgraph JWXT["内师大教务系统 (jwxt.imnu.edu.cn)"]
    P1["学籍卡片 /admin/xsd/xsjbxx/xskp"]
    P2["全部成绩页 /admin/xsd/xsdcjcx/qbcjcx"]
    P3["个人课表页 queryKbForXsd & 学号兜底"]
  end

  subgraph Core["@superjlu/core"]
    Parser["parseImnuStudentProfile()\n提取 college / major / cohort / name"]
    State["SavedState & AppState\naccount.{college,major,cohort}\nprefs.{gpaRule:'auto', cohort, major}"]
    Engine["createGradeRules()\neffective('auto', {major, cohort}) -> 'imnu-cs' | 'reported'\npointOf(grade, 'imnu-cs', cohort)"]
    Calc["computeGrades()\n支持 2022-2023 阶梯制 & 2024-2025 线性+五级+二级制"]
  end

  subgraph UI["@superjlu/ui (成绩页 & 更多页)"]
    Summary["成绩汇总卡\n规则胶囊: 自动 · 计算机科学技术学院绩点计算\n必修课学位绩点达标提示 (1.9 / 2.3)"]
    Sheet["绩点规则与对比浮层\n展示教务识别专业/年级 + 手动覆盖(离线导入可用)\n多规则总绩点对比 & 逐课差异"]
  end

  P1 & P2 & P3 --> Parser --> State --> Engine --> Calc --> Summary & Sheet
```

---

## Proposed Changes

### 1. 核心契约与状态持久化 (`@superjlu/core`)

#### [MODIFY] [api.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/api.ts)
- 扩展 `GpaRuleId` 联合类型：
  ```ts
  export type GpaRuleId = 'jlu-2016' | 'jlu-new' | 'reported' | 'imnu-cs';
  ```
- 扩展 `AppState['account']` 学籍信息字段（向后兼容旧缓存）：
  ```ts
  account: {
    username: string;
    studentId?: string;
    name?: string;
    college?: string;
    major?: string;
    cohort?: number;
    className?: string;
  } | null;
  ```
- 扩展 `Prefs` 新增可选 `major: string | null`（默认 `null`，未手动覆盖时自动同步自 `account.major`，与 `cohort` 机制一致，方便离线导入成绩单时也能手动指定专业与年级）。

#### [MODIFY] [state.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/state.ts) & [login-commit.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/auth/login-commit.ts)
- `defaultPrefs()` 中将 `gpaRule` 默认值设为 `'auto'`，新增 `major: null`。
- `SavedState` 新增 `explicitMajor?: boolean`（与现有 `explicitCohort: boolean` 对称）。
- `normalizeSaved()` 中：若旧存档未在 `record.edited` 中手动改过 `'gpaRule'` 且值为旧默认 `'reported'`，平滑迁移为 `'auto'`；当 `!record.explicitCohort` 时，年级优先级为 **`record.account?.cohort ?? inferredCohort(studentId ?? username)`**（教务学籍年级优先，学号前 4 位兜底）；当 `!record.explicitMajor` 时，`prefs.major = record.account?.major ?? null`。

---

### 2. 教务系统学籍（学院 / 专业 / 年级）自动采集 (`@superjlu/core/jwxt`)

#### [MODIFY] [imnu.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/jwxt/imnu.ts)
- 新增 `ImnuStudentProfile` 类型与 `parseImnuStudentProfile(payloadOrHtml: unknown)` 解析器：
  - **JSON 结构识别**：兼容超星教务常见学籍字段 `yxmc / xymc`（学院）、`zymc / zyfxmc`（专业）、`nj / sznj / rxnj`（四位年级数字，如 `2024` 或 `"2024级"`）、`bjmc`（班级）、`xm`（姓名）、`xh`（学号）。
  - **HTML 表格与信息栏识别**：解析超星学籍卡片 `/admin/xsd/xsjbxx/xskp`、成绩查询页 `/admin/xsd/xsdcjcx/qbcjcx`（或 `xsdQueryXscj`）及课表页 `queryKbForXsd` 中的 `<th>/<td>`、`<li>/<span>` 标签对（匹配 `院系/学院`、`专业/专业名称`、`年级/所在年级/入学年级`、`班级/行政班`）以及 `input[type=hidden]` 隐藏域。

#### [MODIFY] [jwxt/index.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/jwxt/index.ts)
- 在 `createJwxtBatch` 中扩展 `student` 状态为 `{ studentId?: string; name?: string; college?: string; major?: string; cohort?: number; className?: string }`。
- 新增单批次共享（single-flight）的 `loadProfile(owner)` 辅助采集：
  1. 在同步 `schedule` 时顺带用 `parseImnuStudentProfile(htmlRes.text())` 零额外开销提取课表页已有的学籍字段；
  2. 当同步 `grades` 或 `schedule` 且当前尚未拿到 `major` / `cohort` 时，按序轻量请求超星学生端学籍页面（优先 `GET /admin/xsd/xsjbxx/xskp`，若未命中回退 `GET /admin/xsd/xsdcjcx/qbcjcx`），解析 `college`、`major`、`cohort`、`name`、`className`。
  3. **容错隔离**：学籍辅助采集的任何网络/解析异常均被内部捕获降级（回退学号推断年级），**绝不阻塞或导致成绩、课表主流程同步失败**。

#### [MODIFY] [app.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/app.ts)
- 在 `startTermModules` 与 `startModule` 落盘提交时，将 `batch.student()` 采集到的 `college`、`major`、`cohort`、`className` 合并写回 `record.account`，并在 `!record.explicitCohort` / `!record.explicitMajor` 时同步刷新 `record.prefs.cohort` 与 `record.prefs.major`。
- `setSetting` 支持设置 `'major'`（传入 `null` 时重置 `explicitMajor = false` 并恢复教务自动识别的专业）。
- 将 `{ cohort, major, college }` 上下文传入 `rules.effective(...)` 与 `rules.pointOf(...)`。

---

### 3. 「计算机科学技术学院绩点计算」引擎实现 (`@superjlu/core/grades`)

#### [MODIFY] [grades/index.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/grades/index.ts)
- 定义计算机科学技术学院专业匹配常量与判定函数：
  ```ts
  export const IMNU_CS_MAJORS = [
    '计算机科学与技术',
    '网络工程',
    '软件工程',
    '数据科学与大数据技术',
  ] as const;

  export function isImnuCsMajor(major?: string | null): boolean {
    if (!major) return false;
    const base = major.trim().normalize('NFKC').replace(/\s+/g, '').replace(/[([（【].*$/, '');
    return (IMNU_CS_MAJORS as readonly string[]).includes(base);
  }
  ```
- 实现 `imnuCsPoint(grade: Grade, cohort: number | null)`：
  - **≤ 2023 级（2022–2023 级口径）**：
    - 二级制（`grade.passFail`）：优先返回 `grade.reportedPoint`（教务给出 `jd` 时计入 GPA，否则返回 `null` 不计入）；
    - 五级制：`优/优秀=4.5, 良/良好=3.5, 中/中等=2.5, 及格=1.5, 不及格=0`；
    - 百分制：按 `[95, 4.5], [90, 4.0], [85, 3.5], [80, 3.0], [75, 2.5], [70, 2.0], [65, 1.5], [60, 1.0]` 阶梯查表，`< 60` 返回 `0`。
  - **≥ 2024 级（2024–2025 级口径，含未知年级兜底）**：
    - 五级制：`优/优秀=4.5, 良/良好=3.5, 中/中等=2.5, 及格=1.5, 不及格=0`；
    - 二级制：`合格/通过=3.0, 不合格/不通过/未通过=0`；
    - 百分制：`score < 60 ? 0 : Math.round((Math.min(100, score) - 50) * 10) / 100`。
- 新增工学学士学位必修课达标线辅助函数 `imnuCsDegreeRequirement(cohort: number | null): number`（`<= 2023` 返回 `1.9`，`>= 2024` 返回 `2.3`）。
- 在 `createGradeRules` 中注册规则信息与 `effective` 自动匹配逻辑：
  - `info` 新增：
    ```ts
    {
      id: 'imnu-cs',
      label: '计算机科学技术学院绩点计算',
      summary: '适用于计算机科学与技术、网络工程、软件工程、数据科学与大数据技术专业：2022–2023 级按 4.5 分制 0.5 阶梯换算；2024–2025 级按 5.0 分制线性换算（60 分=1.0，每增 1 分+0.1；五级制 4.5/3.5/2.5/1.5/0；二级制合格=3.0、不合格=0）。',
      verified: true,
      cohorts: { from: 2022, to: 2025 },
      source: '《计算机科学技术学院各专业本科生学士学位授予说明》',
    }
    ```
  - `effective(preference, cohort, profile?)`：
    - 若 `preference !== 'auto'`，直接返回用户指定的有效规则；
    - 若 `preference === 'auto'`：当 `isImnuCsMajor(profile?.major ?? null)` 为真时返回 `'imnu-cs'`，否则返回 `'reported'`。
- 修正 `computeGrades()` 中的 `passFail` 判断：
  - 先计算 `const point = rules.pointOf(grade, rule, cohort);`；
  - 仅当 `grade.passFail && point === null` 时才以 `'pass-fail'` 排除，从而让 2024–2025 级的二级制课程（`合格=3.0` / `不合格=0`）准确参与平均学分绩点计算。
  - 当 `rule === 'imnu-cs' && cohort === null` 时，在 `warnings` 中加入提示：`'未识别到入学年级，当前默认按 2024–2025 级细则换算，可在绩点规则中指定年级。'`

---

### 4. 前端成绩页、规则浮层与更多页展示 (`@superjlu/ui`)

#### [MODIFY] [store.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/grades/store.ts) & [grades/logic.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/grades/logic.ts)
- `RULE_SHORT` 增加 `'imnu-cs': '计算机科学技术学院绩点计算'`。
- `previewTotals` 与 `ruleDiff` 同步核心的 `passFail` 规则（当 `pointOf(g, rule) !== null` 时二级制课程参与预览与逐课差异对比）。
- 新增 `computeRequiredGpa(grades, pointOf, rule, terms?)` 纯函数，用于在启用 `'imnu-cs'` 时实时计算当前「必修课平均学分绩点」并对照 `1.9` / `2.3` 学位要求。

#### [MODIFY] [grades/index.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/grades/index.tsx)
- **规则胶囊**：当 `prefs.gpaRule === 'auto'` 时显示 `自动 · 计算机科学技术学院绩点计算`（或未命中时 `自动 · 教务单科绩点`）；`useMemo` 依赖项加入 `st.prefs.major` 与 `st.account?.major`。
- **单行成绩渲染 (`Row`)**：当 `g.passFail` 但当前规则给出了绩点 `p !== null` 时，右侧显示 `绩点 3.0` / `绩点 0.0`（而非 `—`），且不再置灰为未计入。
- **汇总卡底部说明 (`.gr-notes`)**：当生效规则为 `'imnu-cs'` 时，展示当前匹配的年级计分档位（如 `软件工程 · 2024 级（5.0 线性制）`）以及必修课平均学分绩点与工学学士学位授予线（`1.9` / `2.3`）达标状态。

#### [MODIFY] [grades/sheets.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/grades/sheets.tsx) & [grades.css](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/grades/grades.css)
- **「自动（按教务专业与年级匹配）」单选项**：置于规则单选列表首位，展示当前教务同步到的专业与年级（如 `当前教务学籍：计算机科学技术学院 · 软件工程 · 2024 级 → 自动启用「计算机科学技术学院绩点计算」`）。
- **专业与年级核对/手动设置栏（`.gr-cohort`）**：
  - 展示当前生效的专业与四位入学年级；
  - 支持在未登录离线导入 Excel/CSV 或跨年级测算时手动切换专业（快捷选择本院 4 个专业或输入其他专业）与入学年级，并提供「恢复按教务自动识别」按钮。
- **各规则结果对比与逐课差异**：完整纳入 `计算机科学技术学院绩点计算` 与 `教务单科绩点`、`内师大标准换算` 的总绩点对比及逐课绩点差异列表。

#### [MODIFY] [more/logic.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/more/logic.ts) & [fake/index.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/fake/index.ts) & [demo/index.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/demo/index.ts)
- `accountLine` 在存在 `account.major` / `account.cohort` 时拼接展示（如 `20241105xxx · 软件工程 2024 级 · 教务会话有效`），方便用户确认教务识别到的专业和年级。
- 演示模式（`demo`）与前端开发环境（`FakeApp`）示例账号补充 `college: '计算机科学技术学院'`、`major: '计算机科学与技术'`、`cohort: 2024`，并更新 `settings.set('major', ...)` 支持。

---

## Verification Plan

### Automated Tests

1. **核心层单元测试**（新增与扩展 [imnu.test.ts](file:///Users/ericlv/SuperIMNU/packages/core/test/imnu.test.ts) 及 [grades.test.ts](file:///Users/ericlv/SuperIMNU/packages/core/test/grades/grades.test.ts)）：
   - 验证 `parseImnuStudentProfile` 从学籍卡片 HTML、成绩页 HTML 及 JSON 数据中提取 `college`、`major`、`cohort`；
   - 验证四个专业在 `gpaRule: 'auto'` 下自动命中 `'imnu-cs'`，非本院专业自动回退 `'reported'`；
   - 逐档验证 **2022–2023 级** 全部 9 个分数段（`100, 95, 94, 90, 89, 85, 84, 80, 79, 75, 74, 70, 69, 65, 64, 60, 59, 0`）及五级制的单科绩点；
   - 逐项验证 **2024–2025 级** 百分制线性公式（`100→5.0, 95→4.5, 90→4.0, 83→3.3, 75→2.5, 61→1.1, 60→1.0, 59→0`）、五级制（`优=4.5, 良=3.5, 中=2.5, 及格=1.5, 不及格=0`）与二级制（`合格=3.0, 不合格=0` 计入 GPA 且不计入加权均分）；
   - 验证教务同步集成流程：登录后 `sync.all()` 自动拉取学籍专业与年级并触发 `'imnu-cs'` 计算。
2. **UI 逻辑与差分对照测试**（扩展 [packages/ui/test/unit/grades.test.ts](file:///Users/ericlv/SuperIMNU/packages/ui/test/unit/grades.test.ts)）：
   - 将 `'imnu-cs'`（覆盖 2022/2023 与 2024/2025 年级及二级制课程）加入 `previewTotals` 与核心 `computeGrades` 的随机种子差分测试（5 种子 × 30 组）；
   - 验证 `ruleDiff` 在二级制与线性绩点下的逐课差异提取及必修课学位绩点计算。
3. **全仓类型检查、构建与 macOS 原生 XCTest 套件**：
   ```sh
   npm run typecheck
   node --test packages/core/test/imnu.test.ts packages/core/test/grades/grades.test.ts
   node --test packages/ui/test/unit/grades.test.ts
   npm test -w @superjlu/design
   xcodegen generate --spec apps/apple/project.yml
   xcodebuild -project apps/apple/SuperIMNU.xcodeproj -scheme SuperIMNU-macOS \
     -destination 'platform=macOS' -derivedDataPath apps/apple/build CODE_SIGNING_ALLOWED=NO test
   ```

### Manual Verification

1. 执行 `./apps/apple/scripts/install-macos.sh --open`（使用本机固定证书 `SuperIMNU Local Sign` 签名，保留钥匙串会话）编译安装并启动 `/Applications/SuperIMNU.app`。
2. 在已登录状态下点击同步（`⌘R`）：
   - 进入「更多」页核对账号卡片是否正确显示从教务同步到的专业与年级；
   - 进入「成绩」页核对顶部规则胶囊是否自动切换为 `自动 · 计算机科学技术学院绩点计算`，检查单科绩点（含百分制、五级制、二级制）及汇总平均学分绩点、必修课学位绩点提示是否准确；
   - 打开「绩点规则」浮层，检查各规则对比表与逐课差异，以及离线导入成绩单时的手动专业/年级切换。
