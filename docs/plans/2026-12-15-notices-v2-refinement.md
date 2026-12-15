# 通知栏三项体验与准确性修订计划（v2）

## 问题根因分析

结合你的截图与实机实测，三个问题的精确原因如下：

### 1. 为什么进度显示 `1385 / 1385`、只扫到 23 条，且全部被标成「已下架」？

- **`1385` 不是「1385 条通知」，而是「全站候选文章编号数量」**：
  - 计算机科学技术学院官网（`cs.imnu.edu.cn`）所有栏目（通知公告、学院动态、党团建设、科学研究、师资名录等）共用同一套自增文章编号池：早期约 `1001–1920`（步长 1），2025 年 3 月迁移后为 `2064–5844`（步长 10、尾号 4），加起来一共约 `1385` 个编号槽位。
  - 在这 1385 个全站编号中，归属于「通知公告（栏目 `1029`）」且尚未被彻底删除的文章**确实只有 23 篇**：其中 **8 篇目前在官网列表在榜**（`2124, 2704, 4324, 4364, 4714, 5094, 5334, 5404`），另外 **15 篇已经从官网列表下架**（例如截图里找回的 2026-09-07 推免拟推荐名单公示）。
  - 界面文案写成 `已完成：1385 / 1385 · 新发现 23 条` 非常容易让人误以为「共有 1385 条通知却漏抓了」。
- **为什么在榜的 8 篇也被误标成「已下架」？（明确 Bug）**：
  - 截图中副标题是 `公开学院官网直连 · 免登录`，说明进入后**直接点了「开始回溯」，没有先点「刷新」**。
  - 当前 `backfill()` 在启动探测前**没有先抓取官网当前的在榜列表**，导致 `knownIds` 为空；随后 `scanBodaHistory()` 探测到这 8 篇在榜文章时，代码硬编码把所有扫描到的条目一律标成了 `listed: false`（`已下架`）！

### 2. 未来多站点扩展：「先筛选、后抓取、不合并不同网站」

- 当前通知页一进来就默认选中了 `college:cs-tzgg`，且底层把多个已选频道的通知混在同一个 `st.notices` 列表里展示。
- 后续接入教务处、研究生院、其他学院官网时，这种设计会造成不同网站混杂，也违背「先选官网、再看该官网通知」的直觉。

### 3. 缺少「全部已读」按钮

- 回溯一次找到几十甚至上百条历史通知后，逐条点击标为已读非常繁琐，需要一键批量标为已读。

---

## 修改方案

```mermaid
flowchart TD
  A["进入通知页"] --> B["顶部来源筛选器：① 选择官网（学院/机关）→ ② 选择该官网下的栏目"]
  B --> C{"是否已选择官网与栏目？"}
  C -->|未选| D["展示官网/栏目选择卡片（不自动抓取，不默认进入某学院）"]
  C -->|已选| E["仅展示该官网当前栏目的通知（绝不跨站合并）"]
  E --> F["刷新：仅抓取当前栏目的全量在榜列表，标记在榜(listed=true) / 已下架(listed=false)"]
  E --> G["历史回溯：先自动同步在榜列表取得 liveIds，再限速探测非在榜编号，只在 !liveIds.has(id) 时标「已下架」"]
  E --> H["工具栏：全部 / 在榜 / 已下架 / 未读 + 排序切换 + 「全部已读」按钮"]
```

### 改动一：修复「已下架」误标 & 明确回溯进度文案

1. **回溯前强制校对在榜列表**（[packages/core/src/notices/index.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/index.ts)、[packages/core/src/notices/history.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/history.ts)）：
   - `backfill(channel)` 启动时**先自动执行一次该栏目的在榜列表全量抓取**（`refreshChannel(channel, false)`），把当前官网页面上看得到的文章全部标为 `listed: true`（在榜），并把它们的编号收集为 `liveIds`。
   - 随后的 ID 探测跳过 `liveIds`，并且仅当 `!liveIds.has(id)` 时才标为 `listed: false`（已下架）；同时支持重新校准已有缓存里被误标的条目。
   - 这样对计算机学院·通知公告来说：8 篇在榜文章**不会带「已下架」标签**，只有真正从官网列表消失的那 15 篇（如推免公示）才会带「已下架」标签。
2. **微调分段编号区间**（[packages/core/src/notices/catalog.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/catalog.ts)）：
   - 按实测结果收紧空洞段：`1001–1920`（步长 1）+ `2064+`（步长 10、尾号 4），省去近百次无效探测。
3. **进度条与提示文案改清晰**（[packages/ui/src/pages/notices/index.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/index.tsx)）：
   - 进度文案改为：`已排查全站编号 X / Y 个（Z%）· 本栏目共命中 N 条（官网在榜 A 条，找回已下架 B 条）`，消除「1385 条通知」的歧义。
   - 筛选胶囊拆清：`全部` / `官网在榜` / `已下架` / `未读`。

---

### 改动二：按「官网 → 栏目」先筛选后抓取，彻底隔离不同网站

1. **目录引入「站点（Site）」一级层级**（[packages/core/src/notices/catalog.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/catalog.ts)、[packages/core/src/api.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/api.ts)）：
   - 每个栏目条目补充 `siteId`（如 `'cs'`）、`siteName`（如 `'计算机科学技术学院'`）、`siteCategory`（`'学院' | '机关'`）、`columnName`（如 `'通知公告'`）。
   - 新增按站点聚合的 `noticeSites()` 元数据，后续接入教务处或其他学院只需加站点配置，前端自动出现。
2. **「先筛选、后抓取」交互与严格分站展示**（[packages/ui/src/pages/notices/index.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/index.tsx)、[packages/ui/src/pages/notices/logic.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/logic.ts)）：
   - 顶部新增显眼的**来源筛选栏**（`选择官网` 下拉/弹窗筛选按钮 + 该官网下的栏目切换胶囊）。
   - 首次进入通知页（未选择官网时）展示清晰的**官网筛选选择界面**，不自动进入计算机学院、不静默联网抓取。
   - 选定某个官网和栏目后：
     - **列表严格只显示当前所选官网 + 栏目的通知**（`item.source === activeChannel`），绝不与其他网站的通知合并；
     - **刷新按钮**只刷新当前所选栏目（新增 `notices.refresh({ channel })` 单栏目刷新支持）；
     - **回溯面板**只针对当前所选栏目运行；
     - `⌘R` 全量同步教务数据时不再自动在后台拉取通知，完全遵循「先筛选、后抓取」。

---

### 改动三：新增「全部已读」按钮

1. **核心层新增批量已读接口**（[packages/core/src/api.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/api.ts)、[packages/core/src/notices/index.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/index.ts)、[packages/core/src/app.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/app.ts)、[packages/ui/src/fake/pages-b.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/fake/pages-b.ts)）：
   - 新增 `notices.markAllRead(channel?: NoticeSource): void`：传入当前栏目 `channel` 时，一次原子写入将该栏目下所有未读通知全部设为 `read: true`。
2. **UI 工具栏新增「全部已读」按钮**（[packages/ui/src/pages/notices/index.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/index.tsx)）：
   - 放在通知列表工具栏右侧（排序按钮旁），当前栏目有未读时可点击，无未读时自动置灰禁用；点击后立即清除所有未读圆点并弹出轻量提示（如 `已将本栏目 15 条通知标为已读`）。

---

## 需要你确认的 3 个小细节

> [!IMPORTANT]
> **Q1 进入通知页的初始态**：首次进入通知页是未选择状态（先选官网）；那你选过一次（比如选了计算机学院·通知公告）并重启 App 后，希望**每次打开都重新回到「未选择官网」**，还是**记住上次停在的官网/栏目**（顶部随时一键点筛选切换）？

> [!IMPORTANT]
> **Q2 选好官网和栏目后的抓取时机**：选中「计算机科学技术学院 → 通知公告」且本地尚无缓存时，是**等你手动点「刷新 / 开始回溯」才联网**，还是**选完栏目后自动抓取一次当前在榜列表**（回溯仍需手动点）？

> [!NOTE]
> **Q3 「全部已读」范围**：默认只把**当前所选栏目**里的未读全部标为已读，不影响其他官网/栏目的未读状态，这样合理吗？

---

## 拟修改文件清单（批准后再执行，并同步归档本计划到 `docs/plans/2026-12-15-notices-v2-refinement.md`）

### Core
- [MODIFY] [packages/core/src/api.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/api.ts) — `refresh` 支持 `channel` 参数；新增 `markAllRead(channel?)`；`BackfillProgress` 增加 `liveCount` / `delistedCount`；频道元数据补充 `siteId` / `siteName` / `columnName`。
- [MODIFY] [packages/core/src/notices/catalog.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/catalog.ts) — 增加站点层级字段并优化 `CS_IMNU_STRIDES` 区间。
- [MODIFY] [packages/core/src/notices/channels.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/channels.ts) — 返回包含站点分组信息的频道表。
- [MODIFY] [packages/core/src/notices/history.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/history.ts) — 接收 `liveIds`，仅对非在榜文章标 `listed: false`。
- [MODIFY] [packages/core/src/notices/index.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/notices/index.ts) — `backfill` 启动前先刷新在榜列表；`refresh({ channel })` 支持单栏目刷新；新增 `markAllRead(channel?)`。
- [MODIFY] [packages/core/src/app.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/app.ts) — 透出 `markAllRead` 与单栏目 `refresh`；`sync.all()` 不自动后台抓取通知。
- [MODIFY] [packages/core/src/state.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/state.ts) — `noticeChannels` 默认为空数组 `[]`（不再默认硬绑计算机学院）。

### UI
- [MODIFY] [packages/ui/src/pages/notices/logic.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/logic.ts) — 新增 `listed`（官网在榜）筛选、按站点分组纯函数 `groupSites()`。
- [MODIFY] [packages/ui/src/pages/notices/index.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/index.tsx) — 重构为「官网筛选器 → 栏目切换 → 单栏目隔离展示」；新增「全部已读」按钮；修正回溯进度文案。
- [MODIFY] [packages/ui/src/pages/notices/notices.css](file:///Users/ericlv/SuperIMNU/packages/ui/src/pages/notices/notices.css) — 官网筛选栏、空筛选引导卡片与工具栏按钮样式（严格使用 design tokens）。
- [MODIFY] [packages/ui/src/fake/pages-b.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/fake/pages-b.ts) — 同步 `markAllRead` 与单栏目 `refresh`。

## 验证计划

- 单元测试：[imnu-history.test.ts](file:///Users/ericlv/SuperIMNU/packages/core/test/notices/imnu-history.test.ts) 新增回归用例：
  - 未先点击刷新直接调用 `backfill()`，验证官网在榜 8 条保持 `listed: true`、其余已下架条目为 `listed: false`；
  - `markAllRead(channel)` 只标记当前栏目未读，不影响其他栏目；
  - `refresh({ channel })` 只抓取目标栏目。
- UI 单元测试：[notices-logic.test.ts](file:///Users/ericlv/SuperIMNU/packages/ui/test/unit/notices-logic.test.ts) 新增 `listed` 筛选与站点分组测试。
- 全量检查：`npm run typecheck`、`npm test -w @superjlu/design`、`npm run build -w @superjlu/ui`、`xcodebuild test`，最后重新构建并更新 `/Applications/SuperIMNU.app`。
