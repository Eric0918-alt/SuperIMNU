#!/bin/bash
set -euo pipefail

apple="$SRCROOT"
repo="$(cd "$apple/../.." && pwd)"
resources="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
ui="$TARGET_TEMP_DIR/atlas-ui"

# GUI launches of Xcode do not inherit interactive shell PATH additions. Keep a caller-provided Node 26+
# (CI setup-node, nvm) first; fall back to Homebrew only when PATH has no suitable node.
if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' >/dev/null 2>&1; then
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
fi
cd "$repo"
node -e 'if (+process.versions.node.split(".")[0] < 22) throw new Error("Apple 构建需要 Node.js 22 或更新版本")'
if [[ ! -d node_modules ]]; then
  echo '请先在仓库根目录执行 npm ci' >&2
  exit 1
fi
rm -rf "$ui"
node scripts/build-apple/ui.mjs "$ui" "$CONFIGURATION"

mkdir -p "$resources/ui"
/usr/bin/rsync -r --delete "$ui/" "$resources/ui/"
if [[ "$CONFIGURATION" == Debug ]]; then
  mkdir -p "$resources/testpage"
  /usr/bin/rsync -r --delete "$apple/testpage/" "$resources/testpage/"
fi
