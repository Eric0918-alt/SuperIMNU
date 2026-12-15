# 学院 / 机关「历史通知」通知栏 — 实现计划

## 结论先行

**能实现**，但要说清边界：「所有曾经发布过的」只能做到**站点上仍可访问的全部文章**——已被管理员彻底删除、或撤回发布的文章拿不回来（实测有空壳页面）。

### 原应用（SuperJLU-atlas）有没有？
- **部分有**：上游有「通知」页，抓吉大 OA 和**学院官网列表的第 1 页**（OA 支持「加载更多」）。抓到的条目会缓存在本地，所以只要当时抓到过，之后下架了也还在。
- **没有**的部分：拿不到「装 App 之前」和「列表翻页之外」的通知，也**不能找回已从列表下架、但网址还能打开的通知**。
- **在 SuperIMNU 里的现状**：通知页代码还在（[notices/index.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/index.tsx)），但
  - 被 [tabs.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/app/tabs.tsx) 的 `ENABLED_TABS` 隐藏了；
  - 学院目录 [catalog.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/catalog.ts) 和 OA 模块还是**吉大的**，而网络白名单 [allowlist.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/allowlist.ts) 只放行 `*.imnu.edu.cn`，所以现在开启也没法用。

## 背景：实测内蒙古师范大学网站结构（2026-12-15）

| 站点 | CMS | 「通知公告」栏目 | 现象 |
|---|---|---|---|
| 计算机科学技术学院 `cs.imnu.edu.cn` | 博达站群（`_sitegray`、`info/栏目ID/文章ID.htm`） | `tzgg.htm` → 栏目 ID **1029** | 列表**只剩 8 条**（共8条） |
| 教务处 `jwc.imnu.edu.cn` | 博达站群 | `tzgg.htm` → 栏目 ID **1172**，分页 `tzgg/N.htm` | 共 151 条，25 页 |
| 学校主站 `www.imnu.edu.cn` | 博达站群 | 待逐个确认 | — |

关键发现（这三点决定了方案可行）：
1. **文章 ID 是全站递增的整数**。计算机学院的 ID 都以 4 结尾、步长 10（2124 … 5404 … 5614）；教务处步长 1。
2. **静态地址要求栏目和 ID 对得上**：`info/1029/5404.htm` → 200，`info/1011/5404.htm` → 404。所以按「指定栏目 + 遍历 ID」探测，返回 200 的就**一定属于这个栏目**。
3. 抽样扫了 4334–4704 这一段（38 次请求，间隔 0.3 秒）：拿到 30 多篇带标题和日期的文章，**列表上大多已经看不到**；少数 ID 是空壳页（已删除），这些找不回来。

## 方案：三层数据来源，合并成一条时间线

```mermaid
flowchart TD
  A["用户选来源：例如 计算机学院·通知公告"] --> B["① 列表全量翻页 tzgg.htm + tzgg/N.htm"]
  B --> C["② 本地永久归档：只增不删，列表上没了就标「已下架」"]
  A --> D["③ 深度回溯（手动触发）：按 ID 区间探测 info/1029/{id}.htm"]
  D -->|200| E["解析标题、日期、正文"]
  D -->|404| F["跳过并记住已扫描"]
  E --> C
  C --> G["通知栏：按发布时间排序，可切换正序/倒序，筛选「已下架」"]
```

- **① 列表全量翻页**：开销小、结果可靠，每次刷新都跑。
- **② 本地归档**：现有的 `NoticeCache.items` 本来就不会删条目，再加个 `listed` 标记：这次刷新在列表里没看到的，标成「已下架」。
- **③ 深度回溯**：
  - **步长识别**：拿已知 ID 求差值的最大公约数，再算余数（计算机学院是 10 / 4，教务处是 1 / 0），候选数量能少到十分之一。
  - **扫描范围**：从栏目里已知的最大 ID 往下扫到 ID 下限。默认只回溯「近 N 年」，靠「ID 随时间单调递增」用二分法定位年份对应的 ID，用户也可以选「全部」。
  - **限速、可中断续扫**：默认每秒 2 个请求、单并发，进度存盘，下次接着扫；扫完后只增量扫新 ID。
  - **规模估算**：计算机学院大约 560 次请求，约 5 分钟。教务处步长 1，「全部」大约 6000 次（约 50 分钟），所以默认按年份限定范围。

> [!WARNING]
> 深度回溯本质上是对学校网站的批量访问。只访问公开、无需登录的页面，不绕过任何权限，但要**严格限速**、带真实 UA，并且只在用户手动点击时运行（不在后台自动扫）。

---

## 已确认决策（2026-12-15）

- **A1 首批来源**：先收录**计算机科学技术学院（`cs.imnu.edu.cn`）全部 10 个可抓取栏目**（通知公告 `1029`、学院动态 `1011`、本科生教育 `1025`、研究生教育 `1026`、继续教育 `1044`、科学研究 `1053`、党团建设 `1028`、公共资源 `1030`、师资名录 `1019`、师资队伍 `1020`），教务处留待后续讨论。
- **A2 回溯策略**：默认**全部历史**（仍支持切换近 2 年 / 近 1 年），限速每秒 2 次请求，支持暂停与续扫；分段步长兼容早期 `1000–1999`（步长 1）与迁移后 `2004+`（步长 10、尾号 4），并以首页最新文章 ID 作为探测上界。
- **A3 遗留 OA**：直接停用移除原吉大「校内通知（OA）」，通知栏仅展示内师大学院与管理机构官网（且无需登录教务即可公开刷新/回溯）。
- **A4 互联网档案馆**：接入 `web.archive.org` 作为可选补充（放行 `web.archive.org` 域名白名单），通过 CDX 接口与历史列表快照尝试补回已彻底删除的文章，网络不可用时静默降级不阻断主流程。

---

## 改动清单

### Core：数据与抓取

#### [MODIFY] [catalog.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/catalog.ts)
把吉大目录换成内师大目录，并增加博达栏目 ID（深度回溯要用）：
```ts
export type CollegeParser = 'boda' | 'link';
// [key, 名称, 分组, 列表 URL, 解析器, 博达栏目 ID]
export const collegeCatalog = [
  ['cs-tzgg',  '计算机科学技术学院·通知公告', '学院', 'https://cs.imnu.edu.cn/tzgg.htm',  'boda', 1029],
  ['jwc-tzgg', '教务处·通知公告',             '机关', 'https://jwc.imnu.edu.cn/tzgg.htm', 'boda', 1172],
  // 其余按 Q1 逐站添加
] as const;
```

#### [MODIFY] [college.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/college.ts)
- 复用现有 `boda` 解析，用计算机学院的 `a.nLink` 结构和日期格式补测试夹具。
- 新增 `parseBodaPager(html)`：解析「共N条」和 `tzgg/N.htm`，用于全量翻页。
- 新增 `parseBodaArticle(html)`：从详情页取标题（去掉「-计算机科学技术学院」后缀）和「日期：YYYY-MM-DD」，识别空壳页（无标题、无日期）。

#### [NEW] history.ts（`packages/core/src/notices/history.ts`）
深度回溯的纯逻辑和扫描器：
```ts
export interface ScanState { step: number; residue: number; low: number; high: number; cursor: number; done: boolean }
export function detectStride(ids: number[]): { step: number; residue: number }  // 用差值 gcd，并兜底为 1
export function* candidates(s: ScanState): Generator<number>                    // 从 cursor 往下，按步长
export async function scanColumn(opts: {
  base: string; columnId: number; state: ScanState;
  fetch: (url: string) => Promise<{ status: number; html: string }>;
  rate: number; signal: AbortSignal; onFound(item): void; onProgress(s: ScanState): void;
}): Promise<ScanState>
export async function idForDate(...)  // 二分法：给定年份找出起始 ID
```

#### [MODIFY] [index.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/index.ts)
- `refreshChannel` 对学院栏目支持全量翻页（`more` 不再直接返回空）。
- `merge`：这次列表里没出现的同栏目条目标 `listed: false`，**不删除**。
- `NoticeCache` 新增 `scans?: Record<NoticeChannel, ScanState>`，随缓存加密保存，下次续扫。
- 新增 `backfill(channel, { range })`、`cancelBackfill()`、进度事件。

#### [MODIFY] [api.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/api.ts)
```ts
export interface NoticeItem { /* 现有字段 */ listed?: boolean; origin?: 'list' | 'scan' }
export interface BackfillProgress { channel: NoticeChannel; scanned: number; total: number; found: number; done: boolean }
// notices: { …; backfill(ch, opts): Promise<BackfillProgress>; cancelBackfill(): void }
```

#### [MODIFY] [channels.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/channels.ts) / [oa.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/oa.ts)
按 Q3 处理吉大 OA（默认移出频道列表）。

---

### UI：通知栏

#### [MODIFY] [tabs.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/app/tabs.tsx)
`ENABLED_TABS` 加回 `'notices'`；快捷键 `⌘4` 改为通知，「更多」顺延为 `⌘5`（README 同步更新）。

#### [MODIFY] [notices/index.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/index.tsx)、[logic.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/logic.ts)、[notices.css](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/notices.css)
- 顶部：选来源（沿用现有频道选择器，分组「学院 / 机关」）。
- 工具条：**排序切换（最新在前 / 最早在前）**、筛选「全部 / 仅已下架」、按钮「回溯历史通知」（弹出范围选择：近 1 年 / 近 2 年 / 全部）。
- 列表项：日期 + 标题 + 「已下架」徽标；点开走现有详情页，也能在浏览器里打开原网址。
- 回溯进度条：已扫 / 总数 / 新发现，可暂停。
- `logic.ts` 新增 `sortByTime(items, dir)`、`applyFilter` 支持 `'delisted'`。

#### [MODIFY] [types.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/types.ts)、[bridge/mock.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/bridge/mock.ts)、[fake/data.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/fake/data.ts)
同步新字段和接口，mock 里给一组示例数据（含已下架条目）。

### macOS 原生
预计**不改**：请求走现有 core transport，白名单已覆盖 `*.imnu.edu.cn`。实施时会核对 [PROTOCOL.md](file:///Users/ericlv/SuperIMNU/packages/ui/src/bridge/PROTOCOL.md)，看 RPC 方法是否需要在 Swift 端注册。

### 文档
#### [NEW] `docs/notices-imnu.md`：数据来源、限速策略、能力边界（删除的文章找不回）。

---

## 验证计划

### 自动化测试
```sh
npm run typecheck
node --test packages/core/test/notices      # 新增：博达列表/分页/详情解析、detectStride、candidates、scanColumn（mock fetch）、merge 标记已下架
npm test -w @superjlu/ui                     # 新增：sortByTime、delisted 筛选
```
测试夹具用实测抓取的 `cs.imnu.edu.cn/tzgg.htm`、`jwc.imnu.edu.cn/tzgg.htm` 和若干详情页 HTML（脱敏后存进 `packages/core/test/notices/fixtures/`）。

### 线上冒烟（手动、限速）
- 计算机学院·通知公告：刷新 → 8 条；回溯「近 1 年」→ 能找回列表上已看不到的条目，抽查 5 条网址都能打开、栏目都对。
- 教务处：全量翻页拿到约 151 条，和「共151条」对上。

### 手动验证（你来看）
1. 打开 App → 通知 → 选「计算机科学技术学院·通知公告」。
2. 点「回溯历史通知 → 近 1 年」，看进度条，可暂停再继续。
3. 切换排序、筛选「仅已下架」，点开一条已下架通知能看到正文。
4. 断网重开 App，已抓到的历史仍在。
