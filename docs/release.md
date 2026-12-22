# SuperIMNU 发布说明（macOS）

SuperIMNU 仅面向 **macOS 13+**（Apple Silicon 与 Intel 通用安装包），通过 [`.github/workflows/release.yml`](../.github/workflows/release.yml) 自动构建并发布 GitHub Release。

## 自动发版流程

- 推送 `v*` 附注标签（如 `v1.1.0`，预发布可用 `v1.1.0-beta.1`）后，GitHub Actions 会在 `macos-latest` 上：
  1. 执行 `npm ci`、`npm run typecheck`、`@superjlu/design` 校验及核心/UI 单元测试；
  2. 安装 `xcodegen` 并运行 `./apps/apple/scripts/release-macos.sh --ad-hoc ./dist` 构建通用安装包 `SuperIMNU-macOS-universal.dmg`（`arm64 + x86_64`，ad-hoc 签名）；
  3. 生成 `SHA256SUMS.txt` 与发布说明（优先读取标签附注正文，并附加提交记录与首次打开引导）；
  4. 上传 Workflow Artifact 并创建/更新对应版本的 GitHub Release。
- 手动演练可在 Actions 中触发 **SuperIMNU macOS Release**（默认勾选 `dry_run` 仅构建校验、不发布 Release）。

## 常用标签命令

```sh
# 查看最新标签
git tag -l 'v*' --sort=-v:refname | head -n 1

# 创建附注标签并推送发版
git tag -a vX.Y.Z -m "本版本更新说明"
git push origin main vX.Y.Z
```

## 本机打包与安装

- **本机安装到 `/Applications/SuperIMNU.app`**：运行 `./apps/apple/scripts/install-macos.sh --open`（自动按 `SUPERIMNU_SIGN_IDENTITY` → 有效的 `Apple Development` 证书 → `SuperIMNU Local Sign` → ad-hoc 的顺序签名，避免重编后丢失钥匙串加密数据）。
- **本机打包通用 DMG**：运行 `./apps/apple/scripts/release-macos.sh --ad-hoc ./dist`，产物位于 `dist/SuperIMNU-macOS-universal.dmg`。

## 校验下载文件

```sh
cd /path/to/downloads
shasum -a 256 -c SHA256SUMS.txt
```
