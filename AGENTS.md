# SuperIMNU 本地开发与安装约定

## macOS 安装与签名（避免丢失钥匙串加密数据）

- 本机已在登录钥匙串中配置固定自签代码签名证书 **`SuperIMNU Local Sign`**。
- 构建并安装到 `/Applications/SuperIMNU.app` 时，**务必运行 `./apps/apple/scripts/install-macos.sh --open`**（或显式使用 `codesign --force --deep --sign "SuperIMNU Local Sign"`）。
- **禁止**在本机存在 `SuperIMNU Local Sign` 时使用 `codesign --sign -`（ad-hoc 签名），否则每次重编都会改变二进制 CDHash，导致 macOS 钥匙串拒绝读取 `io.github.ericlv.superimnu` 主密钥。

## 计划文档归档

- 新功能的实施计划统一按日期命名归档在 `docs/plans/` 下（如 `docs/plans/YYYY-MM-DD-<topic>.md`），不要覆盖仓库根目录历史计划文件。
