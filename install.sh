#!/usr/bin/env bash
# ============================================================
#  QQAI 鲸鱼机器人 · 一键安装
#
#  用法（小白版，一路回车就行）：
#     sudo bash install.sh
#
#  想自己定：
#     sudo bash install.sh --port 18990 --vnc-port 6081 --admin-qq 你的QQ号
#
#  可选参数：
#     --dir <路径>        安装目录，默认 /opt/qqai
#     --port <端口>       控制台端口，默认 18990
#     --vnc-port <端口>   扫码页端口，默认 6081
#     --admin-qq <QQ>     管理员 QQ（同时写进人格卡当主人），可留空
#     --password <口令>   控制台登录口令，不填就随机生成
#     --local-only        只允许本机访问（要自己建 SSH 隧道）
#     --no-qq             跳过固定版 QQ 的安装（不推荐）
#     --no-panel          不装网页控制台
#     --uninstall         卸载（保留数据）
# ============================================================
set -Eeuo pipefail

APP="QQAI 鲸鱼机器人"
DIR="/opt/qqai"
PANEL_PORT="18990"
VNC_PORT="6081"
ADMIN_QQ=""
PANEL_PASS=""
LOCAL_ONLY=0
WITH_QQ=1
WITH_PANEL=1
DO_UNINSTALL=0
PKG="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG="/var/log/qqai-install.log"
START_TS=$(date +%s)

if [ -t 1 ]; then
  R=$'\033[31m'; G=$'\033[32m'; Y=$'\033[33m'; C=$'\033[36m'; B=$'\033[1m'; N=$'\033[0m'
else
  R=""; G=""; Y=""; C=""; B=""; N=""
fi

STEP=0
TOTAL=12
step() { STEP=$((STEP + 1)); printf '\n%s[%d/%d]%s %s%s%s\n' "$C" "$STEP" "$TOTAL" "$N" "$B" "$*" "$N"; }
ok()   { printf '      %s✓%s %s\n' "$G" "$N" "$*"; }
info() { printf '      %s·%s %s\n' "$C" "$N" "$*"; }
warn() { printf '      %s!%s %s\n' "$Y" "$N" "$*"; }
die()  { printf '\n%s✗ %s%s\n\n' "$R" "$*" "$N" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="$2"; shift 2 ;;
    --port) PANEL_PORT="$2"; shift 2 ;;
    --vnc-port) VNC_PORT="$2"; shift 2 ;;
    --admin-qq) ADMIN_QQ="$2"; shift 2 ;;
    --password) PANEL_PASS="$2"; shift 2 ;;
    --local-only) LOCAL_ONLY=1; shift ;;
    --no-qq) WITH_QQ=0; shift ;;
    --no-panel) WITH_PANEL=0; shift ;;
    --uninstall) DO_UNINSTALL=1; shift ;;
    -h|--help) sed -n '3,24p' "$0" | sed 's/^#//'; exit 0 ;;
    *) die "不认识的参数：$1（执行 bash install.sh --help 看用法）" ;;
  esac
done

# 全程留一份日志，出问题好查
mkdir -p "$(dirname "$LOG")" 2>/dev/null || LOG=/tmp/qqai-install.log
exec > >(tee -a "$LOG") 2>&1

CUR_STEP=""
on_error() {
  local code=$?
  [ "$code" = "0" ] && return
  printf '\n%s════════ 安装中断 ════════%s\n' "$R" "$N"
  printf '卡在：%s\n' "${CUR_STEP:-执行脚本}"
  printf '日志：%s\n\n' "$LOG"
  printf '先别急着重装，把上面几十行日志发出来，或在服务器上执行：\n'
  printf '  %sbash %s/scripts/doctor.sh%s\n\n' "$B" "$DIR" "$N"
  printf '常见原因：\n'
  printf '  · 拉镜像超时 —— 服务器连不上 Docker Hub，重跑一次多半能过\n'
  printf '  · 内存不足   —— 至少 2 核 4G，free -h 看一下\n'
  printf '  · 端口被占   —— ss -lntp | grep %s\n\n' "$PANEL_PORT"
  exit "$code"
}
trap on_error ERR

# ---------------- 卸载 ----------------
if [ "$DO_UNINSTALL" = "1" ]; then
  [ "$(id -u)" = "0" ] || die "请用 root 运行"
  printf '%s即将卸载%s（数据目录 %s 会保留，确认不要了再手动删）\n' "$Y" "$N" "$DIR"
  systemctl disable --now qqai-panel qq-freeze.timer >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/qqai-panel.service /etc/systemd/system/qq-freeze.service /etc/systemd/system/qq-freeze.timer
  systemctl daemon-reload >/dev/null 2>&1 || true
  if [ -f "$DIR/docker-compose.yml" ]; then
    (cd "$DIR" && docker compose down --remove-orphans >/dev/null 2>&1) || true
  fi
  rm -f /usr/local/bin/qqai
  ok "已卸载。数据还在 $DIR"
  exit 0
fi

[ "$(id -u)" = "0" ] || die "需要用 root 运行：sudo bash install.sh"

# ============================================================
printf '\n%s%s · 一键安装%s\n' "$B" "$APP" "$N"
printf '%s这套东西会装：QQ 客户端（带扫码页面）+ 机器人框架 + 网页控制台%s\n' "$C" "$N"
printf '装完你只需要：扫码登录 QQ、填模型 API、改人格卡。\n'
printf '全程 5~10 分钟，中间不用管。\n'

# ============================================================
step "检查这台机器合不合格"

[ -f "$PKG/install.sh" ] || die "安装包不完整，缺少 install.sh"
[ -f "$PKG/docker-compose.yml" ] || die "安装包不完整，缺少 docker-compose.yml"
[ -d "$PKG/plugin" ] || die "安装包不完整，缺少 plugin 目录"

. /etc/os-release 2>/dev/null || true
OS_ID="${ID:-unknown}"
case "$OS_ID" in
  ubuntu|debian) ok "系统：${PRETTY_NAME:-$OS_ID}" ;;
  *) warn "系统是 ${PRETTY_NAME:-$OS_ID}，脚本按 Ubuntu/Debian 写的，可能装不下去" ;;
esac
command -v apt-get >/dev/null || die "没有 apt-get，这套只支持 Ubuntu / Debian"

ARCH="$(uname -m)"
[ "$ARCH" = "x86_64" ] || die "CPU 架构是 $ARCH，只能装 x86_64（ARM 机器跑不了 QQ）"
ok "架构：x86_64"

MEM_MB=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo)
if [ "$MEM_MB" -lt 3300 ]; then
  warn "内存只有 ${MEM_MB}MB，QQ 客户端容易卡死，建议 4G 以上（先继续装）"
else
  ok "内存：${MEM_MB}MB"
fi

mkdir -p "$DIR" 2>/dev/null || die "建不了目录 $DIR"
AVAIL_GB=$(df -Pk "$DIR" | awk 'NR==2 {printf "%d", $4/1024/1024}')
if [ "$AVAIL_GB" -lt 10 ]; then
  die "磁盘只剩 ${AVAIL_GB}G，至少要 12G（QQ 目录 + 镜像）"
fi
ok "磁盘：剩 ${AVAIL_GB}G"

# ============================================================
step "安装基础工具"
export DEBIAN_FRONTEND=noninteractive
CUR_STEP="安装基础工具（apt-get）"
APT_OPTS=(-y -qq -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
if ! apt-get update -qq >/dev/null 2>&1; then
  warn "官方源更新失败，换阿里云源再试"
  if [ -f /etc/apt/sources.list ]; then
    cp -n /etc/apt/sources.list "/etc/apt/sources.list.bak.qqai" 2>/dev/null || true
  fi
  sed -i 's|https\?://[a-z0-9.]*\(archive\|security\)\.ubuntu\.com|https://mirrors.aliyun.com|g' /etc/apt/sources.list 2>/dev/null || true
  sed -i 's|https\?://deb\.debian\.org|https://mirrors.aliyun.com|g' /etc/apt/sources.list 2>/dev/null || true
  apt-get update -qq >/dev/null 2>&1 || die "apt 源连不上，检查服务器网络"
fi
apt-get install "${APT_OPTS[@]}" curl ca-certificates tar gzip xz-utils rsync unzip sqlite3 jq tzdata >/dev/null
ok "curl / tar / rsync / sqlite3 / jq 就绪"

# ============================================================
step "安装 Docker"
# 已经装了 docker 但没起，先拉起来
if command -v docker >/dev/null 2>&1; then
  systemctl enable --now docker >/dev/null 2>&1 || true
fi
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  ok "Docker 已装好（$(docker --version 2>/dev/null | awk '{print $3}' | tr -d ,)），直接复用"
else
  CUR_STEP="安装 Docker"
  info "下载安装脚本…"
  if ! curl -fsSL --max-time 90 https://get.docker.com -o /tmp/get-docker.sh 2>/dev/null; then
    warn "官方地址不通，改用阿里云镜像"
    curl -fsSL --max-time 90 https://get.docker.com | bash -s -- --mirror Aliyun || die "Docker 装不上，服务器访问不了外网？"
  else
    bash /tmp/get-docker.sh --mirror Aliyun >/dev/null 2>&1 || bash /tmp/get-docker.sh >/dev/null 2>&1 || die "Docker 安装失败"
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true
  ok "Docker 装好了"
fi

if docker compose version >/dev/null 2>&1; then
  DC=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  DC=(docker-compose)
else
  CUR_STEP="安装 docker compose"
  apt-get install "${APT_OPTS[@]}" docker-compose-plugin >/dev/null 2>&1 || true
  if docker compose version >/dev/null 2>&1; then
    DC=(docker compose)
  else
    curl -fsSL --max-time 120 "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-$(uname -m)" \
      -o /usr/local/bin/docker-compose && chmod +x /usr/local/bin/docker-compose || die "compose 装不上"
    DC=(docker-compose)
  fi
  ok "compose 就绪"
fi
ok "编排：${DC[*]}"

NODE_OK=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "${NODE_MAJOR:-0}" -ge 18 ] && NODE_OK=1
fi
if [ "$WITH_PANEL" = "1" ] && [ "$NODE_OK" = "0" ]; then
  CUR_STEP="安装 Node.js"
  info "下载 Node.js 20…"
  NODE_TAR=node-v20.18.1-linux-x64.tar.gz
  if ! curl -fsSL --max-time 240 "https://nodejs.org/dist/v20.18.1/$NODE_TAR" -o "/tmp/$NODE_TAR" 2>/dev/null; then
    curl -fsSL --max-time 240 "https://npmmirror.com/mirrors/node/v20.18.1/$NODE_TAR" -o "/tmp/$NODE_TAR" || die "Node.js 下载失败，服务器连不上 nodejs.org"
  fi
  tar -xzf "/tmp/$NODE_TAR" -C /usr/local --strip-components=1
  rm -f "/tmp/$NODE_TAR"
  ok "Node.js $(node -v)"
fi
NODE_BIN="$(command -v node || echo /usr/local/bin/node)"

# ============================================================
step "生成配置和口令"
mkdir -p "$DIR"/{astrbot/data,snowluma/{data,config,local,qq},qq-src}
chmod 700 "$DIR" 2>/dev/null || true

rand() { head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-"${1:-16}"; }
[ -n "$PANEL_PASS" ] || PANEL_PASS="$(rand 16)"
VNC_PW="$(rand 12)"
ASTR_PW="$(rand 20)"

if [ -f "$DIR/.env" ]; then
  # 重装时沿用老密码，别把已经登录的 QQ 弄掉
  OLD_VNC="$(sed -n 's/^VNC_PASSWORD=//p' "$DIR/.env" | head -1)"
  if [ -n "$OLD_VNC" ]; then
    VNC_PW="$OLD_VNC"
    ok "检测到旧配置，扫码密码沿用"
  fi
  if [ -z "$PANEL_PASS" ]; then
    OLD_PANEL_PW="$(sed -n 's/^PANEL_PASSWORD=//p' "$DIR/secrets.env" 2>/dev/null | head -1)"
    if [ -n "$OLD_PANEL_PW" ]; then PANEL_PASS="$OLD_PANEL_PW"; fi
  fi
fi

cat > "$DIR/.env" <<EOF
TZ=Asia/Shanghai
ASTRBOT_IMAGE=soulter/astrbot:latest
SNOWLUMA_IMAGE=motricseven7/snowluma:latest
VNC_PASSWORD=${VNC_PW}
BIND_HOST=$([ "$LOCAL_ONLY" = "1" ] && echo 127.0.0.1 || echo 0.0.0.0)
VNC_PORT=${VNC_PORT}
EOF
chmod 600 "$DIR/.env"

cat > "$DIR/secrets.env" <<EOF
PANEL_USERNAME=admin
PANEL_PASSWORD=${PANEL_PASS}
ASTRBOT_USERNAME=astrbot
ASTRBOT_PASSWORD=${ASTR_PW}
SNOWLUMA_USERNAME=admin
SNOWLUMA_PASSWORD=${VNC_PW}
NOVNC_USERNAME=admin
NOVNC_PASSWORD=${VNC_PW}
ONEBOT_TOKEN=${PANEL_PASS}
EOF
chmod 600 "$DIR/secrets.env"
ok "配置写好了（$DIR/.env、$DIR/secrets.env）"

cp -f "$PKG/docker-compose.yml" "$DIR/docker-compose.yml"

# ============================================================
step "下载容器镜像（最慢的一步，别关窗口）"
cd "$DIR"

pull_image() {
  local img="$1" name="$2"
  if docker image inspect "$img" >/dev/null 2>&1; then
    ok "$name 已经有了"
    return 0
  fi
  info "拉取 $name（直连）…"
  if timeout 900 docker pull "$img" >/tmp/qqai-pull.log 2>&1; then
    ok "$name 下载完成"
    return 0
  fi
  local m
  for m in docker.1ms.run dockerproxy.net docker.m.daocloud.io hub.rat.dev; do
    info "直连太慢，换加速线路 $m 重试…"
    if timeout 600 docker pull "$m/$img" >/tmp/qqai-pull.log 2>&1; then
      docker tag "$m/$img" "$img"
      ok "$name 下载完成（走 $m）"
      return 0
    fi
  done
  return 1
}

CUR_STEP="拉取 AstrBot 镜像"
pull_image "soulter/astrbot:latest" "AstrBot（机器人框架）" || \
  die "AstrBot 镜像拉不下来。多半是服务器连不上 Docker Hub，重跑一次，或先给 Docker 配个加速地址再装"
CUR_STEP="拉取 SnowLuma 镜像"
pull_image "motricseven7/snowluma:latest" "SnowLuma（QQ 客户端）" || \
  die "QQ 客户端镜像拉不下来。同上，配个 Docker 加速再重跑"

# ============================================================
step "初始化机器人数据目录"
CUR_STEP="启动 AstrBot 做初始化"
"${DC[@]}" up -d astrbot >/dev/null
info "等它把配置文件写出来…"
READY=0
for _ in $(seq 1 45); do
  if docker exec astrbot test -f /AstrBot/data/cmd_config.json 2>/dev/null; then READY=1; break; fi
  sleep 2
done
[ "$READY" = "1" ] || warn "等配置文件超时，继续尝试（后面可能要在面板里手动补）"
# 等数据库建好，人格卡要写进去
for _ in $(seq 1 25); do
  if docker exec astrbot test -f /AstrBot/data/data_v4.db 2>/dev/null; then break; fi
  sleep 2
done
sleep 2
docker stop astrbot >/dev/null 2>&1 || true
ok "数据目录就绪：$DIR/astrbot/data"

# ============================================================
step "装插件、默认配置、人格卡"
CUR_STEP="安装插件"
TS="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DIR/astrbot/data/plugins"
for p in qqai_control_memory qqai_proactive_memory; do
  [ -d "$PKG/plugin/$p" ] || continue
  if [ -d "$DIR/astrbot/data/plugins/$p" ]; then
    cp -a "$DIR/astrbot/data/plugins/$p" "$DIR/astrbot/data/plugins/$p.bak.$TS"
  fi
  mkdir -p "$DIR/astrbot/data/plugins/$p"
  rsync -a --exclude='__pycache__' --exclude='data/' "$PKG/plugin/$p/" "$DIR/astrbot/data/plugins/$p/"
  ok "插件 $p"
done

mkdir -p "$DIR/astrbot/data/qqai_control"
for f in "$PKG"/config/*.json; do
  [ -f "$f" ] || continue
  n="$(basename "$f")"
  [ -f "$DIR/astrbot/data/qqai_control/$n" ] || cp "$f" "$DIR/astrbot/data/qqai_control/$n"
done
ok "默认开关配置"

PERSONA_FILLED="$DIR/persona.install.txt"
if python3 "$PKG/scripts/fill-persona.py" "$PKG/config/persona.txt" "$PERSONA_FILLED" "$ADMIN_QQ" >/dev/null 2>&1; then
  python3 "$PKG/scripts/bootstrap-persona.py" "$DIR/astrbot/data" "$PERSONA_FILLED" >/dev/null 2>&1 \
    && ok "默认人格卡「温顺」已写入${ADMIN_QQ:+（主人 QQ $ADMIN_QQ）}" \
    || warn "人格卡没写进去，装完在面板「人格」里粘贴 $PERSONA_FILLED 就行"
else
  python3 "$PKG/scripts/bootstrap-persona.py" "$DIR/astrbot/data" "$PKG/config/persona.txt" >/dev/null 2>&1 \
    && ok "默认人格卡「温顺」已写入" \
    || warn "人格卡没写进去，装完在面板「人格」里粘贴 config/persona.txt 就行"
fi

# AstrBot 后台密码换成随机的，别留默认 astrbot
CUR_STEP="设置 AstrBot 后台密码"
export QQAI_DIR="$DIR" QQAI_ADMIN_PW="$ASTR_PW"
if python3 - <<'PY' >/dev/null 2>&1
import hashlib, json, os, secrets
p = os.path.join(os.environ["QQAI_DIR"], "astrbot/data/cmd_config.json")
pw = os.environ["QQAI_ADMIN_PW"]
cfg = json.load(open(p, encoding="utf-8-sig"))
dash = cfg.setdefault("dashboard", {})
salt = secrets.token_hex(16)
digest = hashlib.pbkdf2_hmac("sha256", pw.encode(), bytes.fromhex(salt), 600000).hex()
dash["username"] = "astrbot"
dash["password"] = hashlib.md5(pw.encode()).hexdigest()
dash["pbkdf2_password"] = f"pbkdf2_sha256$600000${salt}${digest}"
dash["password_storage_upgraded"] = True
dash["password_change_required"] = False
json.dump(cfg, open(p, "w", encoding="utf-8-sig", newline="\n"), ensure_ascii=False, indent=2)
PY
then
  ok "后台账号 astrbot / 随机口令"
else
  warn "AstrBot 密码没改成功，后台还是 astrbot / astrbot"
fi

# onebot 连接口令与面板一致
python3 - "$DIR" "$PANEL_PASS" <<'PY' >/dev/null 2>&1 || true
import json, os, sys
d, tok = sys.argv[1], sys.argv[2]
json.dump({"base_url": "http://snowluma:3000", "token": tok},
          open(os.path.join(d, "astrbot/data/qqai_control/onebot.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=2)
PY

# ============================================================
step "安装固定版 QQ（3.2.32）"
if [ "$WITH_QQ" = "1" ]; then
  CUR_STEP="解压固定版 QQ"
  bash "$PKG/scripts/install-qq.sh" "$DIR" || die "QQ 没装成：把 QQ-3.2.32-52194-linux-x64.tar.gz 放进 qq/ 再重跑，或加 --no-qq 只装机器人本体"
  ok "QQ 3.2.32-52194 已就位（这个版本不会被偷偷升级）"
else
  sed -i 's#^      - ./snowluma/qq:/opt/QQ#      \# 未安装固定版 QQ#' "$DIR/docker-compose.yml"
  warn "跳过了 QQ 安装"
fi

# ============================================================
step "启动服务"
CUR_STEP="启动容器"
"${DC[@]}" up -d >/dev/null
ok "容器已启动"

info "等机器人起来…"
UP=0
for _ in $(seq 1 40); do
  if curl -fsS -m 3 -o /dev/null "http://127.0.0.1:6185" 2>/dev/null; then UP=1; break; fi
  sleep 3
done
[ "$UP" = "1" ] && ok "机器人响应正常" || warn "机器人还在启动，第一次会慢一点，稍等一分钟"

# ============================================================
if [ "$WITH_PANEL" = "1" ]; then
  step "安装网页控制台"
  CUR_STEP="安装网页控制台"
  mkdir -p "$DIR/panel"
  rsync -a --exclude='data/' --exclude='bugs.json*' --exclude='maintenance.json' \
        "$PKG/panel/" "$DIR/panel/"

  cat > "$DIR/panel/config.json" <<EOF
{
  "runtime_mode": "server",
  "server": { "host": "127.0.0.1", "port": ${PANEL_PORT}, "remote_root": "${DIR}" },
  "panel": {
    "host": "$([ "$LOCAL_ONLY" = "1" ] && echo 127.0.0.1 || echo 0.0.0.0)",
    "port": ${PANEL_PORT},
    "auth": { "enabled": true, "username": "admin", "password": "${PANEL_PASS}" }
  },
  "astrbot_api_base": "http://127.0.0.1:6185",
  "secrets_file": "${DIR}/secrets.env",
  "admin_qq": "${ADMIN_QQ}",
  "service_urls": {
    "astrbot": "http://127.0.0.1:6185",
    "snowluma": "http://127.0.0.1:5099",
    "novnc": "http://127.0.0.1:${VNC_PORT}/vnc.html"
  }
}
EOF
  chmod 600 "$DIR/panel/config.json"
  sed -i "s/__ADMIN_QQ__/${ADMIN_QQ:-—}/g" "$DIR/panel/app/web/v2/index.html" 2>/dev/null || true

  sed -e "s#__DIR__#${DIR}#g" -e "s#__PORT__#${PANEL_PORT}#g" -e "s#__NODE__#${NODE_BIN}#g" \
      "$PKG/panel/qqai-panel.service" > /etc/systemd/system/qqai-panel.service
  systemctl daemon-reload
  systemctl enable qqai-panel >/dev/null 2>&1
  systemctl restart qqai-panel
  sleep 2

  # 有口令时健康检查会返回 401，这也说明服务活着
  CODE="$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PANEL_PORT}/v2/" || true)"
  if [ "$CODE" = "200" ] || [ "$CODE" = "401" ]; then
    ok "控制台在 ${PANEL_PORT} 端口跑起来了"
  else
    warn "控制台没响应，执行 journalctl -u qqai-panel -n 30 看看"
  fi
else
  warn "按参数跳过了控制台"
fi

# ============================================================
step "开放端口、装守护"
CUR_STEP="配置防火墙"
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow 22/tcp >/dev/null 2>&1 || true
  if [ "$WITH_PANEL" = "1" ]; then ufw allow "${PANEL_PORT}/tcp" >/dev/null 2>&1 || true; fi
  if [ "$WITH_QQ" = "1" ]; then ufw allow "${VNC_PORT}/tcp" >/dev/null 2>&1 || true; fi
  ok "ufw 已放行 ${PANEL_PORT} / ${VNC_PORT}"
elif command -v firewall-cmd >/dev/null 2>&1 && systemctl is-active --quiet firewalld 2>/dev/null; then
  firewall-cmd --permanent --add-port=22/tcp >/dev/null 2>&1 || true
  if [ "$WITH_PANEL" = "1" ]; then firewall-cmd --permanent --add-port="${PANEL_PORT}/tcp" >/dev/null 2>&1 || true; fi
  if [ "$WITH_QQ" = "1" ]; then firewall-cmd --permanent --add-port="${VNC_PORT}/tcp" >/dev/null 2>&1 || true; fi
  firewall-cmd --reload >/dev/null 2>&1 || true
  ok "firewalld 已放行"
else
  ok "系统防火墙没开，不用管"
fi

if [ "$WITH_QQ" = "1" ]; then
  CUR_STEP="配置 QQ 版本守护"
  cp -f "$PKG/scripts/freeze-qq.sh" "$DIR/freeze-qq.sh"
  chmod +x "$DIR/freeze-qq.sh"
  cat > /etc/systemd/system/qq-freeze.service <<EOF
[Unit]
Description=QQAI freeze QQ version
[Service]
Type=oneshot
ExecStart=/bin/bash ${DIR}/freeze-qq.sh
EOF
  cat > /etc/systemd/system/qq-freeze.timer <<EOF
[Unit]
Description=Run QQ version freeze every 30 min
[Timer]
OnBootSec=3min
OnUnitActiveSec=30min
[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now qq-freeze.timer >/dev/null 2>&1
  ok "每 30 分钟自动检查一次 QQ 版本"
fi

mkdir -p "$DIR/scripts"
cp -f "$PKG/scripts/qqai" /usr/local/bin/qqai 2>/dev/null || true
cp -f "$PKG/scripts/doctor.sh" "$DIR/scripts/doctor.sh" 2>/dev/null || true
chmod +x /usr/local/bin/qqai "$DIR/scripts/doctor.sh" 2>/dev/null || true

# ============================================================
step "收尾自检"
CUR_STEP="自检"
PUBIP="$(curl -fsS -m 6 https://api.ipify.org 2>/dev/null || curl -fsS -m 6 https://ipv4.icanhazip.com 2>/dev/null || echo '')"
PUBIP="$(printf '%s' "$PUBIP" | tr -d '[:space:]')"
[ -n "$PUBIP" ] || PUBIP="<你的服务器IP>"

if [ "$LOCAL_ONLY" = "1" ]; then
  PANEL_URL="http://127.0.0.1:${PANEL_PORT}"
  VNC_URL="http://127.0.0.1:${VNC_PORT}/vnc.html"
else
  PANEL_URL="http://${PUBIP}:${PANEL_PORT}"
  VNC_URL="http://${PUBIP}:${VNC_PORT}/vnc.html"
fi

cat > "$DIR/安装结果.txt" <<EOF
============================================================
 QQAI 鲸鱼机器人 —— 安装结果
 装于 $(date '+%Y-%m-%d %H:%M')
============================================================

【控制台】 ${PANEL_URL}
           账号  admin
           口令  ${PANEL_PASS}

【扫码页】 ${VNC_URL}
           密码  ${VNC_PW}
           （里面是一台虚拟桌面，手机打开，用 QQ 扫码登录）

【AstrBot 原生后台】 http://127.0.0.1:6185  （只在本机，一般用不到）
           账号  astrbot
           口令  ${ASTR_PW}

------------------------------------------------------------
 下一步三步：
 1. 打开「扫码页」，用要当机器人的那个 QQ 扫码登录
 2. 打开「控制台」→ 模型接入 → 填 API 地址和 Key → 测连通 → 设为默认
 3. 控制台 → 人格 → 里面已有一张「温顺」，按你的口味改

 常用命令（SSH 里直接敲）：
   qqai            看状态和地址口令
   qqai logs       看机器人日志
   qqai restart    重启机器人
   qqai doctor     出问题了跑这个
   qqai pass       重设控制台口令

 安装目录 ${DIR}
 安装日志 ${LOG}
============================================================
EOF
chmod 600 "$DIR/安装结果.txt"

END_TS=$(date +%s)
COST=$(( (END_TS - START_TS) / 60 ))

printf '\n%s╔══════════════════════════════════════════════════════════╗%s\n' "$G" "$N"
printf '%s║%s  %s装好了！%s 用时约 %s 分钟\n' "$G" "$N" "$B" "$N" "$COST"
printf '%s╚══════════════════════════════════════════════════════════╝%s\n\n' "$G" "$N"
printf '  %s控制台%s   %s%s%s\n' "$B" "$N" "$C" "$PANEL_URL" "$N"
printf '           账号 %sadmin%s   口令 %s%s%s\n' "$B" "$N" "$B" "$PANEL_PASS" "$N"
printf '\n'
printf '  %s扫码页%s   %s%s%s\n' "$B" "$N" "$C" "$VNC_URL" "$N"
printf '           密码 %s%s%s\n' "$B" "$VNC_PW" "$N"
printf '\n'
printf '  %s接下来%s   1) 扫码页登录 QQ   2) 控制台填模型 API   3) 改人格卡\n' "$B" "$N"
printf '\n'
printf '  打不开？先看这两条：\n'
printf '    · 云服务器要去控制台的安全组里放行 %s 和 %s 端口\n' "$PANEL_PORT" "$VNC_PORT"
printf '    · 在服务器上自查：curl -I http://127.0.0.1:%s/v2/\n' "$PANEL_PORT"
printf '\n'
printf '  以上信息同时写进了 %s%s/安装结果.txt%s（随时 %sqqai%s 再看一遍）\n' "$B" "$DIR" "$N" "$B" "$N"
printf '\n'
exit 0
