#!/usr/bin/env bash
# 安装固定版本的 QQ（3.2.32-52194），解压到 $DIR/snowluma/qq，被 compose 挂到 /opt/QQ
#
# QQ 包不放仓库里（250MB，GitHub 单文件上限 100MB），任选一种方式提供：
#   1) 把 QQ-3.2.32-52194-linux-x64.tar.gz 放进包的 qq/ 目录
#   2) 环境变量 QQ_PACKAGE_URL 指向直链（Release / 自己的对象存储都行）
set -euo pipefail
DIR="${1:-/opt/qqai}"
PKG="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="$DIR/snowluma/qq"
SRC_TGZ="$PKG/qq/QQ-3.2.32-52194-linux-x64.tar.gz"
PIN="3.2.32-52194"

if [ ! -f "$SRC_TGZ" ] && [ -n "${QQ_PACKAGE_URL:-}" ]; then
  echo "本地没有 QQ 包，尝试下载：$QQ_PACKAGE_URL"
  mkdir -p "$PKG/qq"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 2 --connect-timeout 20 -o "$SRC_TGZ" "$QQ_PACKAGE_URL" || rm -f "$SRC_TGZ"
  elif command -v wget >/dev/null 2>&1; then
    wget -O "$SRC_TGZ" "$QQ_PACKAGE_URL" || rm -f "$SRC_TGZ"
  fi
fi

if [ ! -f "$SRC_TGZ" ]; then
  cat <<EOF
缺少 QQ 安装包：qq/QQ-3.2.32-52194-linux-x64.tar.gz

两种解决办法（顺序无所谓）：
  1. 把包放进 qq/ 目录，重跑：bash install.sh
  2. 用直链装：QQ_PACKAGE_URL=https://.../QQ-3.2.32-52194-linux-x64.tar.gz bash install.sh

只想先跑机器人本体（自己另配 QQ 协议端）：
  bash install.sh --no-qq
EOF
  exit 1
fi

mkdir -p "$TARGET"
if [ -x "$TARGET/qq" ]; then
  echo "QQ 已存在，跳过解压（如需重装先删 $TARGET）"
else
  echo "解压 QQ $PIN -> $TARGET"
  tar -xzf "$SRC_TGZ" -C "$TARGET"
fi

chmod +x "$TARGET/qq" 2>/dev/null || true
chmod 4755 "$TARGET/chrome-sandbox" 2>/dev/null || true
chown -R 1000:1000 "$TARGET" 2>/dev/null || true

# 保留一份原始包，freeze-qq.sh 用它还原
mkdir -p "$DIR/qq-src"
cp -n "$SRC_TGZ" "$DIR/qq-src/" 2>/dev/null || true

echo "QQ $PIN 安装完成"
