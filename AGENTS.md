# SuperIMNU 本地开发与安装约定

## macOS 安装与签名（避免丢失钥匙串加密数据）

- 本机已配置带固定 `TeamIdentifier` 的 **`Apple Development`** 证书（以及备用自签证书 `SuperIMNU Local Sign`）。
- 构建并安装到 `/Applications/SuperIMNU.app` 时，**务必运行 `./apps/apple/scripts/install-macos.sh --open`**。脚本会按 `SUPERIMNU_SIGN_IDENTITY` → 有效的 `Apple Development` 证书 → `SuperIMNU Local Sign` → ad-hoc `-` 的顺序自动选择签名身份。
- **禁止**在存在有效 `Apple Development` 证书时退回自签证书或 `codesign --sign -`（ad-hoc 签名）：二者均无 `TeamIdentifier`，macOS `login.keychain-db` 的分区 ACL（`partition_id`）都会回退到按二进制 CDHash 匹配；又因 `SecureStore.swift` 读取主密钥时禁用了交互弹窗（`Keychain.withoutInteraction`），重编后二进制 CDHash 变化会直接导致钥匙串拒绝读取 `io.github.ericlv.superimnu` 主密钥并启动失败。
- 如 `Apple Development` 证书未出现在 `security find-identity -v -p codesigning` 有效列表中（例如缺少 WWDR G3 中间证书），需先将 Apple WWDR G3 中间证书（`http://certs.apple.com/wwdrg3.der`）导入登录钥匙串。

## 计划文档归档

- 新功能的实施计划统一按日期命名归档在 `docs/plans/` 下（如 `docs/plans/YYYY-MM-DD-<topic>.md`），不要覆盖仓库根目录历史计划文件。

## GitHub 推送与自动发版约定

- 仓库已配置纯 macOS 自动构建发布工作流 [`.github/workflows/release.yml`](.github/workflows/release.yml)：推送 `v*` 标签后会自动在 `macos-latest` 上跑校验、构建通用 `.dmg` 安装包（`SuperIMNU-macOS-universal.dmg` + `SHA256SUMS.txt`）并自动发布 GitHub Release。
- **每次用户要求将改动推送至 GitHub 时**（除非用户明确声明「只推代码、不发版」），除提交并推送 `main` 分支外，**必须顺便打一个新的版本附注标签并一并推送**，触发自动发版：
  1. 先执行 `git tag -l 'v*' --sort=-v:refname | head -n 1` 查看最新标签；无标签时首个版本为 `v1.0.0`，之后按语义化版本递增（缺陷修复/小调整递进修订号 `vX.Y.(Z+1)`，新增功能递进次版本号 `vX.(Y+1).0`；用户指定版本号时以用户为准）。
  2. 使用 **附注标签（`git tag -a vX.Y.Z -m "..."`）**，在标签说明正文中用简洁的中文分条写出**本版本相对上一版本的新增功能与修复内容**（工作流会自动将该正文写入 GitHub Release 发布说明，并附加提交记录、SHA-256 校验码与首次打开引导）。
  3. 执行 `git push origin main vX.Y.Z` 同步推送代码与版本标签，并在回复中附上新版本号与 GitHub Releases / Actions 链接。
