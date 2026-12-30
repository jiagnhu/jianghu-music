#!/bin/zsh -l
# 双击启动江湖音乐（macOS）
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then
  echo "需要先安装 Node.js（20 或更新版本）：https://nodejs.org"
  read -k1 "?按任意键退出"
  exit 1
fi
exec node server.mjs --open
