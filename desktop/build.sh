#!/bin/zsh
# 打包 macOS 桌面版到 dist/江湖音乐.app。需要 Xcode 命令行工具和 Node.js。
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
OUT="$ROOT/dist/江湖音乐.app"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
APP="$WORK/app.app"
VERSION=$(node -p 'require("./package.json").version')
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/app/desktop"

swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos14.0" desktop/App.swift -o "$APP/Contents/MacOS/JianghuMusic"
NODE=$(node -p process.execPath)
cp "$NODE" "$APP/Contents/MacOS/node"
mkdir "$APP/Contents/Resources/licenses"
cp LICENSE "$APP/Contents/Resources/licenses/JianghuMusic.txt"
# 随软件分发 Node 必须附上它的许可证，找不到就停下
cp "${NODE:h:h}/LICENSE" "$APP/Contents/Resources/licenses/Node.txt"
cp -R server.mjs package.json lib public "$APP/Contents/Resources/app/"
cp desktop/main.mjs "$APP/Contents/Resources/app/desktop/"

swiftc desktop/icon.swift -o "$WORK/icon"
"$WORK/icon" public/icon.svg "$WORK/icon.png"
mkdir "$WORK/icon.iconset"
for s in 16 32 128 256 512; do
  sips -z $s $s "$WORK/icon.png" --out "$WORK/icon.iconset/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$WORK/icon.png" --out "$WORK/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$WORK/icon.iconset" -o "$APP/Contents/Resources/icon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>local.jianghu.music</string>
  <key>CFBundleName</key><string>江湖音乐</string>
  <key>CFBundleDisplayName</key><string>江湖音乐</string>
  <key>CFBundleExecutable</key><string>JianghuMusic</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.music</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSAllowsArbitraryLoadsInWebContent</key><true/>
  </dict>
</dict></plist>
PLIST

xattr -cr "$APP"
# 证书指纹写在 desktop/.signing 里；没有这个文件就用本机临时签名
SIGN_ID=${SIGN_ID:-$(cat desktop/.signing 2>/dev/null || echo -)}
codesign --force --timestamp=none --sign "$SIGN_ID" "$APP/Contents/MacOS/node"
codesign --force --timestamp=none --sign "$SIGN_ID" "$APP"
codesign --verify --deep --strict "$APP"
mkdir -p dist
rm -rf "$OUT"
ditto "$APP" "$OUT"
echo "打包好了：$OUT"

# 第一次打包时，把网页版已有的收藏、歌单和缓存带过去。已经有桌面版数据就不动。
DATA="$HOME/Library/Application Support/JianghuMusic"
if [[ -d data && ! -e "$DATA" ]]; then
  ditto data "$DATA"
  echo "已复制现有收藏、歌单和缓存到 $DATA"
fi
