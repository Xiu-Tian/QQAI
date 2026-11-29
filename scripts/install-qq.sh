#!/usr/bin/env bash
# 安装固定版本的 QQ（3.2.32-52194），解压到 $DIR/snowluma/qq，被 compose 挂到 /opt/QQ
#
# QQ 包不放仓库里（250MB，GitHub 单文件上限 100MB）。按下面顺序找：
#   1) 本地 qq/ 目录里已有包（离线整包 / 手动放）
#   2) 环境变量 QQ_PACKAGE_URL 指向的直链（自建对象存储等）
#   3) 内置 DEFAULT_QQ_PACKAGE_URL —— 默认从本仓库的 Release 自动下载
# 所以对普通用户来说，git clone 之后直接 `sudo bash install.sh` 就能装完，
# 不需要手动去 Release 下 254MB 的包。
set -euo pipefail
DIR="${1:-/opt/qqai}"
PKG="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="$DIR/snowluma/qq"
SRC_TGZ="$PKG/qq/QQ-3.2.32-52194-linux-x64.tar.gz"
PIN="3.2.32-52194"

# 内置默认下载地址（改仓库地址时同步改这一行）
DEFAULT_QQ_PACKAGE_URL="${DEFAULT_QQ_PACKAGE_URL:-https://github.com/Xiu-Tian/qqai-whale-2.0/releases/download/v2.0/QQ-3.2.32-52194-linux-x64.tar.gz}"

fetch() {
  url="$1"
  echo "  下载：$url"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -# -o "$SRC_TGZ" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -O "$SRC_TGZ" "$url"
  else
    echo "  没找到 curl 也没有 wget，无法下载" >&2
    return 1
  fi
}

if [ ! -f "$SRC_TGZ" ]; then
  mkdir -p "$PKG/qq"
  DOWNLOADED=0

  # 2) 用户显式指定的直链
  if [ -n "${QQ_PACKAGE_URL:-}" ]; then
    echo "本地没有 QQ 包，尝试用 QQ_PACKAGE_URL 下载"
    if fetch "$QQ_PACKAGE_URL"; then DOWNLOADED=1; else rm -f "$SRC_TGZ"; fi
  fi

  # 3) 内置默认直链：从本仓库 Release 拉
  if [ "$DOWNLOADED" = "0" ] && [ -n "$DEFAULT_QQ_PACKAGE_URL" ] \
     && [ "$DEFAULT_QQ_PACKAGE_URL" != "https://github.com/Xiu-Tian/qqai-whale-2.0/releases/download/v2.0/QQ-3.2.32-52194-linux-x64.tar.gz" ]; then
    echo "本地没有 QQ 包，尝试从默认地址自动下载（254MB，视网速需要几分钟）"
    if fetch "$DEFAULT_QQ_PACKAGE_URL"; then DOWNLOADED=1; else rm -f "$SRC_TGZ"; fi
  fi
fi

if [ ! -f "$SRC_TGZ" ]; then
  cat <<'EOF'
缺少 QQ 安装包：qq/QQ-3.2.32-52194-linux-x64.tar.gz

自动下载没成功，手动解决任选一种：
  1. 从本仓库的 Releases 页下载 QQ-3.2.32-52194-linux-x64.tar.gz，
     放进 qq/ 目录，再重跑：sudo bash install.sh
  2. 指定直链安装：
     QQ_PACKAGE_URL=https://你的地址/QQ-3.2.32-52194-linux-x64.tar.gz sudo bash install.sh

只想先跑机器人本体（自己另配 QQ 协议端）：
  sudo bash install.sh --no-qq
EOF
  exit 1
fi

# 下载完整性粗检：能读出 tar 目录结构才算好包
if ! tar -tzf "$SRC_TGZ" >/dev/null 2>&1; then
  echo "QQ 包损坏（tar 解不开）：$SRC_TGZ" >&2
  echo "删掉它后重跑 install.sh 会自动重新下载。" >&2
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
