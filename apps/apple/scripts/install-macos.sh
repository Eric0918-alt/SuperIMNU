#!/bin/bash
set -euo pipefail

# 本机编译、签名并覆盖安装到 /Applications/SuperIMNU.app。
# 优先使用带固定 TeamIdentifier 的 Apple Development 证书（钥匙串 partition_id 按 teamid: 校验，重编不失效），
# 找不到时回退到固定自签证书 SuperIMNU Local Sign，最后才回退 ad-hoc 签名。
apple="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
derived="$apple/build"
app="$derived/Build/Products/Release/SuperIMNU.app"
dest="/Applications/SuperIMNU.app"
open_after=false
[[ "${1:-}" == "--open" ]] && open_after=true

identity="${SUPERIMNU_SIGN_IDENTITY:-}"
if [[ -z "$identity" ]]; then
  identities="$(security find-identity -v -p codesigning 2>/dev/null || true)"
  dev_identity="$(printf '%s\n' "$identities" | awk '/"Apple Development: / { print $2; exit }')"
  if [[ -n "$dev_identity" ]]; then
    identity="$dev_identity"
  elif printf '%s\n' "$identities" | grep -Fq '"SuperIMNU Local Sign"'; then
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
