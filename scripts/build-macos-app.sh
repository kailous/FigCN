#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="FigCN"
BUILD_DIR="${FIGCN_BUILD_DIR:-$ROOT_DIR/dist-swift}"
APP_BUNDLE="$BUILD_DIR/$APP_NAME.app"

echo "1. 编译 Rust 极简代理内核 (figcn-core)..."
cd "$ROOT_DIR/core"
if [[ "${FIGCN_MAC_ARCH:-}" == "x86_64" ]]; then
  export MACOSX_DEPLOYMENT_TARGET=13.0
  cargo build --release --locked --target x86_64-apple-darwin
  CORE_BIN="$ROOT_DIR/core/target/x86_64-apple-darwin/release/figcn-core"
else
  cargo build --release --locked
  CORE_BIN="$ROOT_DIR/core/target/release/figcn-core"
fi

echo "2. 编译 macOS SwiftUI 应用..."
cd "$ROOT_DIR/macos"
if [[ "${FIGCN_MAC_ARCH:-}" == "x86_64" ]]; then
  swift_args=(--triple x86_64-apple-macosx13.0 --scratch-path "$ROOT_DIR/macos/.build/intel")
  swift build -c release --disable-sandbox "${swift_args[@]}"
  SWIFT_DIR="$(swift build -c release --disable-sandbox "${swift_args[@]}" --show-bin-path)"
else
  swift build -c release --disable-sandbox
  SWIFT_DIR="$ROOT_DIR/macos/.build/release"
fi
SWIFT_BIN="$SWIFT_DIR/FigCN"
HELPER_BIN="$SWIFT_DIR/figcn-proxy-helper"

echo "3. 组装 $APP_NAME.app..."
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"

cp "$ROOT_DIR/macos/Sources/FigCN/Doubao.md" "$APP_BUNDLE/Contents/Resources/Doubao.md"
cp "$ROOT_DIR/macos/Sources/FigCN/AISetup.md" "$APP_BUNDLE/Contents/Resources/AISetup.md"
cp "$SWIFT_BIN" "$APP_BUNDLE/Contents/MacOS/$APP_NAME"
cp "$CORE_BIN" "$APP_BUNDLE/Contents/MacOS/figcn-core"
cp "$HELPER_BIN" "$APP_BUNDLE/Contents/Resources/figcn-proxy-helper"
chmod +x "$APP_BUNDLE/Contents/MacOS/$APP_NAME" "$APP_BUNDLE/Contents/MacOS/figcn-core" "$APP_BUNDLE/Contents/Resources/figcn-proxy-helper"

if [ -f "$ROOT_DIR/icon/icon.icns" ]; then
  cp "$ROOT_DIR/icon/icon.icns" "$APP_BUNDLE/Contents/Resources/icon.icns"
fi
if [ -f "$ROOT_DIR/icon/trayTemplate.png" ]; then
  cp "$ROOT_DIR/icon/trayTemplate.png" "$APP_BUNDLE/Contents/Resources/trayTemplate.png"
fi
if [ -f "$ROOT_DIR/icon/trayTemplate@2x.png" ]; then
  cp "$ROOT_DIR/icon/trayTemplate@2x.png" "$APP_BUNDLE/Contents/Resources/trayTemplate@2x.png"
fi
if [ -d "$ROOT_DIR/mcp/plugin-bridge" ]; then
  rm -rf "$APP_BUNDLE/Contents/Resources/plugin-bridge"
  cp -R "$ROOT_DIR/mcp/plugin-bridge" "$APP_BUNDLE/Contents/Resources/plugin-bridge"
fi

cat > "$APP_BUNDLE/Contents/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>FigCN</string>
  <key>CFBundleIconFile</key>
  <string>icon</string>
  <key>CFBundleIdentifier</key>
  <string>com.rainforest.figcn</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>FigCN</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>4.2.7</string>
  <key>CFBundleVersion</key>
  <string>29</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
EOF

echo "完成: $APP_BUNDLE"
du -sh "$APP_BUNDLE"
