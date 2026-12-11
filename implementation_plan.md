# 内蒙古师范大学（IMNU）macOS 专属客户端改写实施计划（已对齐定稿）

## Goal Description

基于 MIT 开源项目 `SuperJLU-atlas`（v2.0 TypeScript 核心 + Swift AppKit/WebKit 原生外壳），裁剪所有非必要平台与命令行组件，改写适配**内蒙古师范大学（`imnu.edu.cn`）**的纯粹 **macOS 原生桌面窗口 + 顶部菜单栏常驻应用 `SuperIMNU`**（Bundle ID：`io.github.ericlv.superimnu`）。

### 核心目标与已对齐决策清单

1. **平台唯一性与编译管线（纯 macOS 桌面 + 菜单栏）**：
   - 移除 Android、Windows、Linux、iOS、WidgetKit、微信小程序、v1 Python 遗留代码，以及内置 CLI 命令行与 MCP 服务，仅保留纯粹的 macOS 主窗口（`NSWindow` + `WKWebView`）、顶部状态栏菜单（今日/下一节课实时展示）、Dock 剩余课数角标与原生本地上课提醒。
   - **构建管线**：保持 `apps/apple/project.yml` + `xcodegen` + `xcodebuild` 管线（`SuperIMNU-macOS` 与 `HostTests-macOS` 两个 Target），`bundle-assets.sh` Node 门禁兼容 `Node.js >= 22`（本机为 `v26.13.1`），`release-macos.sh` 新增 `--ad-hoc` 免开发者证书通用 `.dmg` 打包模式。

2. **品牌标识与设计系统定制**：
   - 应用名称定为 **`SuperIMNU`**，Bundle ID、钥匙串服务名与 `~/Library/Application Support/<appID>` 统一设为 **`io.github.ericlv.superimnu`**。
   - 内部进程内通信协议 `superjlu-app://bundle`（[BundleScheme.swift](file:///Users/ericlv/SuperIMNU/apps/apple/Shared/Web/BundleScheme.swift)）与 `window.webkit.messageHandlers.superjlu` 保持不变以规避跨层回归风险；所有用户可见文案（含 [tokens.json](file:///Users/ericlv/SuperIMNU/packages/design/tokens.json) 中的 `widget.strings` 状态栏提示）、主题色（切换为内师大校徽主色调并重生成 CSS 与 `SJTheme.swift`）及专属应用图标彻底换新。
   - 在建好新 GitHub 发布仓库前，默认将自动检查更新设为关闭（`updateChannel: 'off'`），并将「更多」页的校园服务导航替换为内师大常用入口（教务系统、教务处官网、图书馆、统一认证中心等，保留原项目 MIT 开源致谢）。

3. **公网直连与真实双模无密码登录架构**（基于对 `jwxt.imnu.edu.cn` 与 `auth.imnu.edu.cn` 实测结果对齐）：
   - **公网直连确认**：实测 `https://jwxt.imnu.edu.cn/`（`303` → `/admin/login` → `/admin/caslogin`）与 `https://auth.imnu.edu.cn/auth/cas/login` 公网 HTTPS 100% 直达，**彻底移除 WebVPN 模块**及前端「校园网直连 / 校外 WebVPN」切换控件。
   - **认证方式对齐**：实测内师大统一身份认证对教务关闭了传统固定密码表单（`sfyczhdl=1`），仅开放**企业微信/微信扫码（默认）、手机验证码（含滑块）、邮箱验证码（含滑块）**。据此采用双入口登录：
     - **应用内「微信扫码登录」（主入口）**：在登录弹窗内直接调用 `auth.imnu.edu.cn` 的 `/auth/base/get_url_qrcode` 拉取二维码并轮询 `/index.php/auth/base/check_comet_login`，扫码确认后自动跟随 CAS Ticket 回调进入 `jwxt.imnu.edu.cn/admin/caslogin` 建立教务会话并 AES-256-GCM 加密持久化 Cookie。
     - **原生 `WKWebView`「打开网页登录」（全能兜底入口）**：在 `HostBridge` 新增 `auth.webLogin` 能力（`AuthWebLoginController.swift`），弹出独立 `460×640` 原生窗口加载学校官方认证页（完整支持微信扫码、手机号+滑块+短信验证码、邮箱验证码），监测重定向进入 `jwxt.imnu.edu.cn` 已登录主页后从 `WKHTTPCookieStore` 提取全量 `*.imnu.edu.cn` 会话 Cookie 注入核心。

4. **校区作息与绩点（GPA）口径**：
   - **统一作息时间表**：赛罕校区与盛乐校区作息一致且无冬夏令时切换，无需在设置页增加作息切换开关；优先从教务课表接口自动解析节次起止时刻（`Period[]`），同时内置抓包核实的默认作息表供离线与演示模式使用。
   - **精简绩点与筛课方案**：仅保留 **`reported`（教务单科绩点，离线导入 Excel/CSV 时优先读表内绩点列并辅以教务标准换算兜底）** 与 **「全部课程（`comprehensive`）+ 用户自定义勾选保存方案」**，彻底移除吉大专属的保研/奖学金预设正则排除方案。

5. **分阶段业务推进与导航同步收敛**：
   - **Phase 1（MVP 核心闭环，本次 Stage 1–4 一次性交付）**：「双模微信扫码/网页登录 + 周课表（含个人加课/改课/导出 `.ics`）+ 成绩与绩点计算（含离线导入 Excel/CSV）+ 考试倒计时 + 顶部菜单栏/Dock 角标/上课提醒」。
   - **导航与快捷键跨层收敛**：通过 `ENABLED_TABS` 在 Phase 1 仅暴露 `schedule`（课表 `⌘1`）、`grades`（成绩 `⌘2`）、`exams`（考试 `⌘3`）、`more`（更多 `⌘4`），并在 Web 前端 [tabs.tsx](file:///Users/ericlv/SuperIMNU/packages/ui/src/app/tabs.tsx)、[keys.ts](file:///Users/ericlv/SuperIMNU/packages/ui/src/app/keys.ts) 与 macOS 原生系统菜单栏 [DesktopController.swift](file:///Users/ericlv/SuperIMNU/apps/apple/macOS/DesktopController.swift) 同步隐藏二期模块（`academic`、`rooms`、`notices`）。
   - **Phase 2（进阶服务扩展，Stage 5）**：后续接入「培养方案与学业完成度 + 赛罕/盛乐校区空教室查询 + 博达站群（VSB9）通知聚合与关键词订阅」。

---

## Phase 0：内师大教务抓包样本输入（`captures/`）

- 仓库根目录已配置 `.gitignore` 忽略 `captures/` 与 `*.har`，防止任何个人学号、Cookie 或成绩数据进入 Git 历史。
- 从 `captures/` 中的真实 `.har`（或 JSON 样本）提取并脱敏：
  1. **CAS 回调建会链路**：`auth.imnu.edu.cn` 回调 `jwxt.imnu.edu.cn/admin/caslogin?ticket=...` 后的会话 Cookie（如 `uid` / `JSESSIONID` / Token）与登录态探测接口。
  2. **当前学期/校历与每节课起止时间**（`Calendar` & `Period[]`）。
  3. **个人课表接口**（`CourseSlot[]`：课程名、教师、周次、星期、节次、校区/教学楼教室）。
  4. **历史成绩接口**（`Grade[]`：学期、课程名、课程号、课程性质、学分、成绩、单科绩点）。
  5. **考试安排接口**（`Exam[]`：科目、日期、起止时间、考场、座位号）。
  6. *（可选顺带采集供 Phase 2 备用）*：培养方案/学业进度接口与空闲教室查询接口。

---

## Architecture & Execution Roadmap

### 整体系统架构图（纯 macOS 形态）

```mermaid
flowchart TB
  subgraph macOS["macOS 原生宿主 (Swift / AppKit)"]
    Win["DesktopController (NSWindow + 主 WKWebView + ⌘1..⌘4 菜单)"]
    Menu["StatusMenu (顶部菜单栏 + Dock 角标)"]
    AuthWin["AuthWebLoginController (独立 WKWebView 网页登录窗口)"]
    Net["HTTP.swift (Network.framework + *.imnu.edu.cn 白名单)"]
    Store["SecureStore + Keychain (io.github.ericlv.superimnu + AES-256-GCM)"]
    Notif["Notifications (UNUserNotificationCenter 上课提醒)"]
  end

  subgraph Frontend["WebView 前端包 (@superjlu/ui + @superjlu/design)"]
    UI["Preact + Signals (课表 / 成绩 / 考试 / 更多)"]
    Tokens["内师大主题 tokens.json -> CSS & SJTheme.swift"]
  end

  subgraph Core["零依赖业务核心 (@superjlu/core)"]
    Auth["IMNU Auth (应用内微信二维码直连 + WKWebView Cookie 接管)"]
    JWXT["IMNU JWXT Adapter (课表 / 成绩 / 考试 / 校历解析)"]
    Local["纯本地引擎 (课表改课 Overlay / 单科绩点汇总 / Excel 导入 / iCal / 快照)"]
  end

  UI <-->|"Core API (同步状态订阅)"| Core
  Core <-->|"HostBridge (postMessage 异步窄桥)"| Win
  Win --> Net
  Win --> Store
  Win --> Notif
  Win -->|"快照变更通知"| Menu
  Win -->|"打开网页辅助登录"| AuthWin
  AuthWin -->|"提取 WKHTTPCookieStore 会话"| Core
```

### 双入口无密码登录时序图

```mermaid
sequenceDiagram
  actor User as 内师大同学
  participant UI as 登录弹窗 (Preact)
  participant Core as TS 核心 (auth/)
  participant Bridge as Swift HostBridge
  participant AuthWeb as 原生辅助 WKWebView
  participant IMNU as auth.imnu.edu.cn / jwxt.imnu.edu.cn

  alt 方式 A：应用内直接微信扫码（默认首屏）
    UI->>Core: 打开登录弹窗，请求微信二维码
    Core->>Bridge: http.request(GET cas/login + POST get_url_qrcode)
    Bridge->>IMNU: 获取 SID Cookie、二维码 Base64 与 short_id
    Core-->>UI: 渲染内嵌微信二维码
    User->>IMNU: 手机微信/企业微信扫码确认
    loop 轮询扫码状态
      Core->>Bridge: http.request(POST check_comet_login { short_id })
    end
    Core->>Bridge: 提交认证表单跟随 302 Ticket -> jwxt.imnu.edu.cn/admin/caslogin
    Core->>Bridge: store.compareAndSet('core_state', AES-256-GCM 加密会话)
    Core-->>UI: LoginStep = success，自动触发全量同步
  else 方式 B：点击「打开网页登录」（支持手机短信+滑块 / 邮箱验证 / 网页扫码）
    UI->>Core: auth.webLogin()
    Core->>Bridge: auth.webLogin({ url: 'https://jwxt.imnu.edu.cn/', successHost: 'jwxt.imnu.edu.cn' })
    Bridge->>AuthWeb: 弹出 460x640 独立 WKWebView 窗口 (nonPersistent DataStore)
    User->>AuthWeb: 完成手机/邮箱验证码（含滑块）或网页扫码
    AuthWeb->>IMNU: 重定向进入 jwxt.imnu.edu.cn 已登录态页面
    AuthWeb-->>Bridge: 读取 WKHTTPCookieStore 全量 *.imnu.edu.cn Cookie 并关窗
    Bridge-->>Core: 返回标准化 Cookie 列表
    Core->>Bridge: 写入 CookieJar、校验教务会话并加密持久化
    Core-->>UI: LoginStep = success，自动触发全量同步
  end
```

---

## Proposed Changes

按 **Stage 1 → Stage 2 → Stage 3 → Stage 4** 顺序一次性完成 MVP 闭环。

---

### Stage 1：仓库极简瘦身与纯 macOS 构建管线改造

#### [DELETE] 跨平台外壳、小程序与 v1 Python 遗留目录
- 删除多端目录：`apps/android/`、`apps/windows/`、`apps/linux/`、`wechat/`
- 删除非 macOS 构建与发布脚本：`scripts/build-android/`、`scripts/build-linux/`、`scripts/build-windows/`、`scripts/build-apple/core.mjs`、`apps/apple/scripts/release-ios.sh`、`apps/apple/scripts/verify-ios.py`、`apps/apple/scripts/test-verify-ios.py`
- 删除 v1 Python 遗留：`jlu_toolkit/`、`android/`、`packaging/`、`tests/`（根目录 Python 测试）、`pyproject.toml`、`uv.lock`、`start_local.py`、`启动SuperJLU.cmd`、`bench/`
- 删除 Apple 下的 iOS、小组件、CLI 与旧数据迁移：`apps/apple/iOS/`、`apps/apple/Widget/`、`apps/apple/uitests/`、`apps/apple/CLI/`、`apps/apple/Config/iOS.entitlements`、`apps/apple/Config/Widget.entitlements`、`apps/apple/Shared/LegacyStore.swift`、`apps/apple/tests/test-cli.py`
- 删除核心层 CLI / MCP / 旧版迁移 / WebVPN 模块：`packages/core/src/cli/`、`packages/core/src/mcp/`、`packages/core/src/migrate/`、`packages/core/src/vpn/`

#### [MODIFY] [project.yml](file:///Users/ericlv/SuperIMNU/apps/apple/project.yml)
- 工程名更新为 `SuperIMNU`；移除 `SuperJLU-iOS`、`SuperJLUWidget`、`superjlu`（CLI tool）、`HostTests-iOS`、`SimulatorFlow` 五个 Target，仅保留 `SuperIMNU-macOS` 与 `HostTests-macOS`。
- 更新 `PRODUCT_NAME: SuperIMNU`、`PRODUCT_BUNDLE_IDENTIFIER: io.github.ericlv.superimnu`、`CFBundleDisplayName: SuperIMNU`、`CFBundleURLSchemes: [superimnu]`。
- 配置 `NSAppTransportSecurity` 对 `auth.imnu.edu.cn` 子资源的兼容（应对官方认证页内嵌 `http://auth.imnu.edu.cn/files/...` 校徽图片）。

#### [MODIFY] [bundle-assets.sh](file:///Users/ericlv/SuperIMNU/apps/apple/scripts/bundle-assets.sh) & [release-macos.sh](file:///Users/ericlv/SuperIMNU/apps/apple/scripts/release-macos.sh) & [verify-release-assets.sh](file:///Users/ericlv/SuperIMNU/apps/apple/scripts/verify-release-assets.sh)
- `bundle-assets.sh` 移除 `core.iife.js` 与 `Helpers/superjlu` 拷贝逻辑，将 Node 版本检查放宽至 `>= 22`。
- `release-macos.sh` 与 `verify-release-assets.sh` 切换产物名为 `SuperIMNU.app` / `SuperIMNU-macOS-universal.dmg`，移除 CLI 二进制签名检查，并增加 `--ad-hoc` 免证书通用安装包模式。

#### [MODIFY] [HostBridge.swift](file:///Users/ericlv/SuperIMNU/apps/apple/Shared/HostBridge.swift) & `apps/apple/tests/*.swift`
- 移除 `LegacyStore`、`Contents/Helpers/superjlu` 钥匙串信任路径及 `"legacy-import"` 能力声明。
- 清理 `apps/apple/tests/` 中针对 `LegacyStore` 与 `CLI/CoreRuntime` 的旧测试。

---

### Stage 2：内师大品牌视觉、域名白名单与原生 `WKWebView` 登录桥

#### [MODIFY] [tokens.json](file:///Users/ericlv/SuperIMNU/packages/design/tokens.json) & [gen.mjs](file:///Users/ericlv/SuperIMNU/packages/design/scripts/gen.mjs) & `assets/brand/`
- 将 `tokens.json` 主强调色（`accent` / `accentFill` / `focus` / `today` / `nowLine`）切换为内蒙古师范大学校徽标准色系（浅色与深色模式满足 WCAG 对比度校验），将 `widget.strings` 中的 `"SuperJLU"` 全部更新为 `"SuperIMNU"`。
- 裁剪 `gen.mjs` 中已删除端（Android XML、微信小程序 WXSS、Linux/Win C 头文件）的冗余产物校验或同步精简测试，生成全新的 `SuperIMNU` 品牌 SVG 标识与 macOS [AppIcon.appiconset](file:///Users/ericlv/SuperIMNU/apps/apple/macOS/Assets.xcassets/AppIcon.appiconset)。

#### [MODIFY] [Support.swift](file:///Users/ericlv/SuperIMNU/apps/apple/Shared/Support.swift) & [DesktopController.swift](file:///Users/ericlv/SuperIMNU/apps/apple/macOS/DesktopController.swift) & [StatusMenu.swift](file:///Users/ericlv/SuperIMNU/apps/apple/macOS/StatusMenu.swift) & [WebShell.swift](file:///Users/ericlv/SuperIMNU/apps/apple/Shared/Web/WebShell.swift)
- `Support.swift`：`appID = "io.github.ericlv.superimnu"`。
- `DesktopController.swift`、`StatusMenu.swift`、`WebShell.swift`：更新窗口标题、菜单文案、启动失败提示为 `SuperIMNU`；将原生顶部菜单栏「导航」菜单收敛为 Phase 1 四大模块（`课表 ⌘1`、`成绩 ⌘2`、`考试 ⌘3`、`更多 ⌘4`）；在 `DesktopController.capabilities` 中声明 `"web-login"`。

#### [MODIFY] [allowlist.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/allowlist.ts) & [sites.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/net/sites.ts)
- 切换学校域名白名单为 `imnu.edu.cn` 与 `*.imnu.edu.cn`（保留 GitHub Releases 域名），并运行 `node apps/apple/scripts/generate-allowlist.mjs` 生成 [Allowlist.swift](file:///Users/ericlv/SuperIMNU/apps/apple/Shared/Allowlist.swift)。

#### [MODIFY] [host.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/host.ts) & [NEW] `apps/apple/macOS/AuthWebLoginController.swift`
- 在 `HostBridge` 与前端桥接层（`packages/ui/src/bridge/`）新增 `auth.webLogin` 方法与 `'web-login'` `Capability`。
- 实现 `AuthWebLoginController.swift`：使用 `WKWebsiteDataStore.nonPersistent()` 弹出 `460×640` 登录窗口加载 `https://jwxt.imnu.edu.cn/`，当主框架完成 CAS 认证进入 `jwxt.imnu.edu.cn` 非登录路由（排除 `/admin/login` 与 `/admin/caslogin` 未完成态）后，读取 `httpCookieStore.getAllCookies()` 过滤 `imnu.edu.cn` Cookie 回传 TS 核心并关闭窗口。

---

### Stage 3：Phase 1（MVP）核心业务与前端适配

#### [MODIFY] `packages/core/src/auth/` & [api.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/api.ts)
- 实现内师大双模登录控制器：
  1. **应用内微信扫码流**：访问 `auth.imnu.edu.cn/auth/cas/login?service=...` 初始化会话 → `POST /auth/base/get_url_qrcode` 返回二维码 `imageData` 与 `shortId` → 轮询 `POST /index.php/auth/base/check_comet_login` → 扫码成功后提交表单跟随 `302` Ticket 进入 `jwxt.imnu.edu.cn/admin/caslogin` 完成建会。
  2. **原生网页登录接管流**：调用 `host.auth.webLogin(...)` 获取原生 `WKHTTPCookieStore` Cookie 写入核心 `CookieJar`，请求教务用户信息/学期接口核验并提取姓名与学号，加密落盘。

#### [MODIFY] `packages/core/src/jwxt/`（基于 `captures/` 真实抓包实现）
- 替换原金智 EMAP 请求层，按内师大 `jwxt.imnu.edu.cn` 真实接口实现：
  1. **校历与统一作息时间（`fetchCalendarAndPeriods`）**：解析当前学年学期、第 1 周周一日期及赛罕/盛乐统一节次时间表（`Period[]`）。
  2. **个人课表（`fetchSchedule`）**：解析课程、教师、周次、星期、起止节次与地点，输出 `CourseSlot[]`。
  3. **历史成绩（`fetchGrades`）**：解析学期、课程名、课程号、性质、学分、成绩与教务单科绩点，输出 `Grade[]`。
  4. **考试安排（`fetchExams`）**：解析考试科目、日期、时间、考场与座位号，输出 `Exam[]`。

#### [MODIFY] [grades/index.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/grades/index.ts)
- 绩点规则收敛为 `reported`（教务单科绩点，离线导入无绩点列时按抓包核验公式兜底）；预设方案收敛为 `comprehensive`（全部课程），保留用户勾选任意课程并保存自定义方案的全部能力。

#### [MODIFY] [demo/data.ts](file:///Users/ericlv/SuperIMNU/packages/core/src/demo/data.ts) & `packages/ui/src/`
- 替换演示模式为内师大真实风格示例数据（赛罕/盛乐校区教学楼、内师大典型课程与成绩单）。
- 改造登录弹窗（`packages/ui/src/pages/login/`）：默认展示应用内微信扫码二维码（支持自动刷新过期二维码），底部提供「打开网页登录（手机验证码 / 邮箱验证）」按钮。
- 收敛前端导航与设置页：
  - `tabs.tsx` 与 `keys.ts` 按 `ENABLED_TABS = ['schedule', 'grades', 'exams', 'more']` 渲染并绑定 `⌘1`–`⌘4`。
  - `more/index.tsx` 移除 WebVPN 连接方式切换与吉大专属说明，默认 `updateChannel: 'off'`，将「校园服务」更新为内师大常用链接。

---

### Stage 4：本地内师大模拟器（`packages/sim`）与自动化测试改造

#### [MODIFY] `packages/sim/src/` & `packages/*/test/`
- 基于脱敏后的内师大 `auth.imnu.edu.cn`（二维码获取/轮询 + CAS Ticket 签发）与 `jwxt.imnu.edu.cn`（校历、课表、成绩、考试）真实接口结构重写 `packages/sim` 路由。
- 更新 `packages/core`、`packages/design`、`packages/sim`、`packages/ui` 单元测试与端到端测试套件，确保 `npm run typecheck` 与 `npm test` 全绿通过。

---

### Stage 5：Phase 2（进阶模块）预留规划（MVP 交付后按需开启）

1. **培养方案与学业进度**（`academic` 页）：接入培养方案课组完成度树。
2. **赛罕 / 盛乐校区空教室查询**（`rooms` 页）：接入教务空闲教室实时查询。
3. **校园通知聚合**（`notices` 页）：编写博达站群（VSB9）通用解析器，聚合教务处（`jwc.imnu.edu.cn`）、学生工作处及各学院通知与关键词订阅。

---

## Verification Plan

1. **前端与核心全量类型检查及自动化测试**：
   ```sh
   npm ci
   npm run typecheck
   npm test
   ```
2. **macOS 原生工程编译与 XCTest 套件**（安装 Xcode 与 `xcodegen` 后执行；开发阶段同时使用 `swiftc` 进行语法与 SDK 类型预检）：
   ```sh
   xcodegen generate --spec apps/apple/project.yml
   xcodebuild -project apps/apple/SuperIMNU.xcodeproj -scheme SuperIMNU-macOS \
     -destination 'platform=macOS' -derivedDataPath apps/apple/build CODE_SIGNING_ALLOWED=NO test
   ```
3. **本地内师大模拟器端到端验收 & 真实账号验收**：
   - 验证演示模式、应用内微信扫码登录、原生 `WKWebView` 网页登录、离线加密缓存秒开、成绩勾选计算与 Excel 导入、`.ics` 日历导出、顶部菜单栏倒计时与 Dock 角标、`release-macos.sh --ad-hoc ./dist` 通用 `.dmg` 打包。
