#!/bin/bash
set +x
set -euo pipefail
umask 077

ad_hoc=false
if [[ "${1:-}" == "--ad-hoc" ]]; then
  ad_hoc=true
  shift
fi

out_arg="${1:?用法：release-macos.sh [--ad-hoc] <输出目录>}"
apple="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ "$ad_hoc" == true ]]; then
  mkdir -p "$out_arg"
  out="$(cd "$out_arg" && pwd)"
  work="$(mktemp -d "${TMPDIR:-/tmp}/superimnu-macos.XXXXXX")"
  version=()
  [[ -n "${APPLE_VERSION:-}" ]] && version+=("MARKETING_VERSION=$APPLE_VERSION")
  [[ -n "${APPLE_BUILD_NUMBER:-}" ]] && version+=("CURRENT_PROJECT_VERSION=$APPLE_BUILD_NUMBER")
else
  source "$apple/scripts/release-common.sh"
  release_inputs "$out_arg" macos
  identity="$(security find-identity -v -p codesigning | awk '
    /"Developer ID Application: / && index($0, " (" ENVIRON["APPLE_TEAM_ID"] ")\042") {
      print $2
      exit
    }
  ')"
  if [[ -z "$identity" ]]; then
    printf '钥匙串中没有 APPLE_TEAM_ID 对应的 Developer ID Application 签名身份。\n' >&2
    exit 1
  fi
fi

xcodegen generate --spec "$apple/project.yml"
time xcodebuild build -project "$apple/SuperIMNU.xcodeproj" -scheme SuperIMNU-macOS \
  -configuration Release -destination 'generic/platform=macOS' -derivedDataPath "$work/DerivedData" \
  ARCHS='arm64 x86_64' ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO \
  ${version[@]+"${version[@]}"}

stage="$work/stage"
app="$stage/SuperIMNU.app"
dmg="$out/SuperIMNU-macOS-universal.dmg"
mkdir -p "$stage"
ditto "$work/DerivedData/Build/Products/Release/SuperIMNU.app" "$app"
"$apple/scripts/verify-release-assets.sh" "$app"

if [[ "$ad_hoc" == true ]]; then
  local_id="${SUPERIMNU_SIGN_IDENTITY:-}"
  if [[ -z "$local_id" ]] && security find-identity -v -p codesigning 2>/dev/null | grep -Fq '"SuperIMNU Local Sign"'; then
    local_id="SuperIMNU Local Sign"
  fi
  codesign --force --deep --sign "${local_id:--}" "$app"
else
  codesign --force --options runtime --timestamp --sign "$identity" \
    --entitlements "$apple/Config/DeveloperID.entitlements" "$app" 2>&1 | signing_output
fi
lipo -info "$app/Contents/MacOS/SuperIMNU"
ln -s /Applications "$stage/Applications"
rm -f "$dmg"
hdiutil create -volname SuperIMNU -srcfolder "$stage" -format ULMO "$dmg"

if [[ "$ad_hoc" == false ]]; then
  codesign --timestamp --sign "$identity" "$dmg" 2>&1 | signing_output
  time xcrun notarytool submit "$dmg" --key "$ASC_KEY_PATH" --key-id "$ASC_KEY_ID" \
    --issuer "$ASC_ISSUER_ID" --wait 2>&1 | signing_output
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  spctl -a -vvv -t install "$dmg" 2>&1 | signing_output
  spctl -a -vvv "$app" 2>&1 | signing_output
  codesign --verify --strict -vvvv "$dmg" 2>&1 | signing_output
fi
codesign --verify --deep --strict -vvvv "$app"
stat -f '%z bytes  %N' "$dmg"
shasum -a 256 "$dmg"
