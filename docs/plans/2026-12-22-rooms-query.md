# 空教室查询与楼宇当日占用 · 实施方案

## 背景与目标

内师大本科教务（`jwxt.imnu.edu.cn`）提供「空教室查询」（`/admin/xsd/pkgl/kjscx/kjscx`），但原页面必须手动点选周次+星期、57 栋楼宇未按校区联动过滤且混杂线上授课/操场等非自习场地、缺少收藏与楼宇当日占用矩阵。SuperIMNU 虽保留了原 Atlas 的空教室 UI，但 `packages/core/src/rooms/index.ts` 仍硬编码吉大 EMAP 协议（1–14 节、六校区）且在 `tabs.tsx` 中被隐藏。

基于 Chrome DevTools 抓取的内师大真实接口，直接重构核心层与前端界面并正式上线「教室」页。

## 已确认的设计决策

| # | 问题 | 决定 |
| --- | --- | --- |
| 1 | 接口与交付 | 基于真实抓包一步到位，直接对接 `/admin/xsd/pkgl/kjscx/kjscx` 与 `POST /admin/xsd/pkgl/kjscx/getKxjscx?gridtype=jqgrid` |
| 2 | 时间选择 | 双模式切换：默认「按日期查」（校历自动换算周次星期，超出本学期给温和提示并引导切换），支持切到「按周次 · 星期」多选求交集 |
| 3 | 筛选与专用场地 | 精简高频表单（校区、楼宇多选+收藏、最少座位、排除专用教室默认开启，保留 5 类常规教室并隐藏线上/操场等非自习场地）+ 结果区关键词/类型即时筛选 |
| 4 | 楼宇占用加载 | 双入口（搜索结果点击教室/楼宇头「全天占用」 + 表单区直接选楼看全天占用）+ 按需加载（分 3 批并发拉取 1–10 节）+ 5 分钟内存缓存 |
| 5 | 占用矩阵交互 | 完整 1–10 节矩阵（含全天占用教室），支持顶部切日期与同校区切楼宇、表内教室号筛选/仅看有空闲/排除专用教室，点击任意行切换顶部焦点摘要卡 |
| 6 | 导航与演示 | 接入主导航第 5 位（`⌘5`，通知 `⌘6`，更多 `⌘7`），同步 macOS 菜单栏与 README；补充盛乐/赛罕离线演示数据；页头提供「在教务网站查看」按钮 |

## 实测内师大接口要点

- `GET /admin/xsd/pkgl/kjscx/kjscx`：获取当前学年学期、`xqdm` 校区、`jxldm` 楼宇、`jslx` 25 种教室类型字典及 `kxzc` 周次。
- `GET /admin/xsd/pkgl/kjscx/getXnxqByJcxx?xnxq=<term>&xqid=`：获取 1–10 节次配置。
- `POST /admin/xsd/pkgl/kjscx/getKxjscx?gridtype=jqgrid`：
  - 支持 `page.size=500`、`jxldm` 逗号多楼宇、`zcStr` / `xqStr` / `jcStr` 逗号多选单次请求精确求交集；
  - 置空 `zcStr` / `xqStr` / `jcStr` 按校区拉取可获取全校完整教室目录（赛罕 592 间 / 盛乐 798 间）并精确构建校区↔楼宇归属与各楼全量教室清单（持久化缓存 24h）。

## 改动清单

1. **Core 协议与类型**
   - `packages/core/src/api.ts`：向后兼容扩展 `RoomMeta`、`RoomQuery`、`Room`、`RoomDay`。
   - `packages/core/src/rooms/imnu.ts`：新增内师大空教室入口解析、行解析、25 种类型与专用场地判定、日期↔周次边界换算、jqGrid 分页解析与表单构造。
   - `packages/core/src/rooms/index.ts`：全面切换为内师大 `kjscx` 实现，支持 24h 元数据缓存、单次多节次/多楼宇查询与分页完整性校验、1–10 节楼宇全天占用 5 分钟内存缓存。
   - `packages/core/src/app.ts`：传入 `calendar` 上下文，并为演示模式开放 `rooms` 交互。
2. **演示与 Mock**
   - `packages/core/src/demo/data.ts` & `packages/core/src/demo/index.ts`：新增内师大盛乐/赛罕模拟空教室与楼宇占用实现。
   - `packages/ui/src/fake/data.ts` & `packages/ui/src/fake/pages-b.ts`：更新为内师大两校区 + 1–10 节 mock。
3. **UI 与原生外壳**
   - `packages/ui/src/pages/rooms/logic.ts`、`index.tsx`、`rooms.css`：实现双模式表单、1–10 节网格、结果即时筛选、双入口与增强版楼宇全天占用矩阵。
   - `packages/ui/src/app/tabs.tsx`、`apps/apple/macOS/DesktopController.swift`、`README.md`：启用 `rooms` 第 5 位导航与 `⌘5` 快捷键。
4. **测试**
   - 更新 `packages/core/test/rooms/rooms.test.ts` 与 `packages/ui/test/unit/rooms-logic.test.ts`。
