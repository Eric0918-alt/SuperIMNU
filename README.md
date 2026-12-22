# SuperIMNU

> 内蒙古师范大学（IMNU）macOS 原生教务助手 —— 窗口与顶部菜单栏常驻，离线秒开。

> [!NOTE]
> **SuperIMNU** 基于 MIT 开源项目 [SuperJLU-atlas](https://github.com/sweetcornna/SuperJLU-atlas)（原项目 [SuperJLU](https://github.com/Runa-Asahi/SuperJLU)，作者 [@Runa-Asahi](https://github.com/Runa-Asahi)）裁剪改写，专为 **macOS 13+** 与**内蒙古师范大学教务系统（`jwxt.imnu.edu.cn` / `auth.imnu.edu.cn`）**定制。非内蒙古师范大学官方应用。

---

## 功能特性（Phase 1 MVP）

- **双模无密码登录（公网直连，免 VPN）**
  - **应用内微信扫码**：打开登录弹窗直接展示统一身份认证二维码，微信 / 企业微信扫一扫自动建会同步。
  - **原生网页辅助登录**：支持一键呼出独立 `WKWebView` 认证窗口，完整兼容手机短信验证码（含滑块）、邮箱验证码与网页扫码。
- **周课表与个人叠加修改**
  - 自动同步当前学期校历与统一作息时间（1–10 节），高亮今日与当前正在上 / 下一节课倒计时。
  - 支持双击空白格手动加课、修改单周或全学期课程、隐藏某周课程（刷新教务不会覆盖个人修改，支持一键撤销与备份导入/导出）。
  - 一键导出整学期 `.ics` 日历文件（可附带课前提醒，直接双击导入 macOS 系统「日历.app」）。
- **成绩查询与绩点计算**
  - 自动同步历年成绩与教务官方单科绩点，支持按学期筛选、自定义勾选任意课程保存计算方案。
  - 免登录离线可用：支持拖入教务导出的 `.xlsx` / `.xls` / `.csv` 成绩单在本地计算加权平均分与平均学分绩点。
- **考试安排倒计时**
  - 集中展示考试日期、时间、考场与座位号，自动区分待考倒计时、正在进行与已结束，支持一键导出日历。
- **学业进程与培养方案**
  - 对接内师大教务「学业进程」（按培养方案课组树），直观展示已修 / 毕业要求总学分、完成度进度条与各课组学分差额。
  - 展开课组即可查看每门课程的成绩、学分、修读学期与教务原始完成状态，支持按「已修 / 在修 / 未修 / 未通过」快速筛选。
- **学院历史通知栏（免登录直连）**
  - 收录计算机科学技术学院官网全部 10 个核心栏目（通知公告、学院动态、本科/研究生/继续教育、科学研究、党团建设、公共资源、师资名录/队伍），全量翻页抓取并按时间正序/倒序排列。
  - 本地永久归档：官网列表撤下的公示自动标为「已下架」不删除；支持手动限速回溯历史文章编号（可随时暂停续扫）及可选互联网档案馆（`web.archive.org`）快照补充。
- **macOS 原生顶部菜单栏、Dock 角标与上课提醒**
  - 顶部状态栏实时展示正在上 / 下一节课及今日完整课表；关闭主窗口（`⌘W`）后菜单栏常驻。
  - Dock 图标角标动态显示今日剩余未上完课数；支持原生本地通知课前提醒。
- **本地零云端加密存储**
  - 无任何第三方服务器、统计或广告；所有会话、课表与成绩使用 **macOS 系统钥匙串（Keychain）+ AES-256-GCM** 加密保存在本机（`~/Library/Application Support/io.github.ericlv.superimnu`），断网照常秒开查看。

---

## 键盘快捷键

| 快捷键 | 功能 |
| --- | --- |
| `⌘1` / `⌘2` / `⌘3` / `⌘4` / `⌘5` / `⌘6` | 切换至 **课表 / 成绩 / 考试 / 学业 / 通知 / 更多** |
| `⌘R` | 立即同步教务数据 |
| `⌘,` | 打开「更多（设置）」 |
| `⌘W` | 关闭主窗口（顶部菜单栏继续常驻） |
| `⌘Q` | 完全退出 SuperIMNU |

---

## 本地构建与测试

### 环境要求
- macOS 13.0 或更高版本
- Xcode（含 macOS SDK）与 [`xcodegen`](https://github.com/yonaskolb/XcodeGen)（`brew install xcodegen`）
- Node.js `>= 22`

### 常用命令

```sh
# 1. 安装依赖
npm ci

# 2. 运行 TypeScript 类型检查与单元测试
npm run typecheck
npm test -w @superjlu/design
node --test packages/core/test/imnu.test.ts

# 3. 生成 Xcode 工程并运行 macOS 原生 XCTest 测试套件
xcodegen generate --spec apps/apple/project.yml
xcodebuild -project apps/apple/SuperIMNU.xcodeproj -scheme SuperIMNU-macOS \
  -destination 'platform=macOS' -derivedDataPath apps/apple/build CODE_SIGNING_ALLOWED=NO test

# 4. 本机编译并安装到 /Applications/SuperIMNU.app（自动使用本地代码签名证书以保留钥匙串数据）
./apps/apple/scripts/install-macos.sh --open

# 5. 打包 Apple Silicon + Intel 通用免证书安装包 (.dmg)
./apps/apple/scripts/release-macos.sh --ad-hoc ./dist
```

构建完成后，安装包位于 `dist/SuperIMNU-macOS-universal.dmg`（约 1.4 MB）。首次打开未公证的本地构建版本时，请在「应用程序」中按住 `Control` 点按 `SuperIMNU.app` 选择「打开」，或在「系统设置 → 隐私与安全性」中点击「仍要打开」。

---

## 开源许可

本项目采用 [MIT License](LICENSE) 开源，感谢原作者 [@Runa-Asahi](https://github.com/Runa-Asahi)（[SuperJLU](https://github.com/Runa-Asahi/SuperJLU)）与 [SuperJLU-atlas](https://github.com/sweetcornna/SuperJLU-atlas) 项目的优秀架构设计。
