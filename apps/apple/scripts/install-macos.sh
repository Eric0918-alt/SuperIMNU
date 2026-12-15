#!/bin/bash
set -euo pipefail

# 本机编译、签名并覆盖安装到 /Applications/SuperIMNU.app。
# 优先使用固定的本地代码签名证书（保留 macOS 钥匙串授权与本地加密数据），找不到时再回退 ad-hoc 签名。
apple="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
derived="$apple/build"
app="$derived/Build/Products/Release/SuperIMNU.app"
dest="/Applications/SuperIMNU.app"
open_after=false
[[ "${1:-}" == "--open" ]] && open_after=true

identity="${SUPERIMNU_SIGN_IDENTITY:-}"
if [[ -z "$identity" ]]; then
  if security find-identity -v -p codesigning 2>/dev/null | grep -Fq '"SuperIMNU Local Sign"'; then
    identity="SuperIMNU Local Sign"
  else
    identity="-"
  fi
fi

xcodebuild build -project "$apple/SuperIMNU.xcodeproj" -scheme SuperIMNU-macOS \
  -configuration Release -destination 'platform=macOS' -derivedDataPath "$derived" \
  CODE_SIGNING_ALLOWED=NO

"$apple/scripts/verify-release-assets.sh" "$app"

echo "Signing with identity: $identity"
codesign --force --deep --sign "$identity" "$app"
codesign --verify --deep --strict "$app"

pkill -x SuperIMNU 2>/dev/null || true
sleep 0.5
rm -rf "$dest"
ditto "$app" "$dest"
codesign -d -r - "$dest" 2>&1
echo "Installed: $dest"

if [[ "$open_after" == true ]]; then
  open -a "$dest"
fi
