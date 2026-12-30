#!/bin/zsh
# 做公开发布用的安装包：dist/JianghuMusic-<版本>-arm64.dmg。
# 用临时签名，不把个人证书上的名字带给下载的人。
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p 'require("./package.json").version')
DMG="dist/JianghuMusic-$VERSION-$(uname -m).dmg"
SIGN_ID=- ./desktop/build.sh
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
ditto "dist/江湖音乐.app" "$STAGE/江湖音乐.app"
ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -ov -volname "江湖音乐" -srcfolder "$STAGE" -format UDZO "$DMG"
hdiutil verify -quiet "$DMG"
rm -rf "dist/江湖音乐.app"
shasum -a 256 "$DMG"
