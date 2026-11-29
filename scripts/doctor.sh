#!/usr/bin/env bash
# qqai doctor —— 出问题了先跑这个，把输出发人就行
DIR="${1:-${QQAI_DIR:-/opt/qqai}}"
if [ -t 1 ]; then
  R=$'\033[31m'; G=$'\033[32m'; Y=$'\033[33m'; C=$'\033[36m'; B=$'\033[1m'; N=$'\033[0m'
else
  R=""; G=""; Y=""; C=""; B=""; N=""
fi

PASS=0; WARN=0; FAIL=0
good() { PASS=$((PASS+1)); printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
note() { WARN=$((WARN+1)); printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
bad()  { FAIL=$((FAIL+1)); printf '  %s✗%s %s\n' "$R" "$N" "$*"; }
head_() { printf '\n%s%s%s\n' "$B" "$*" "$N"; }

printf '\n%sQQAI 体检%s  %s\n' "$B" "$N" "$(date '+%F %T')"

head_ "1. 机器"
good "$(uname -srm)"
MEM_MB=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo)
[ "$MEM_MB" -ge 3300 ] && good "内存 ${MEM_MB}MB" || note "内存只有 ${MEM_MB}MB，QQ 客户端容易崩"
AVAIL=$(df -Pk "$DIR" 2>/dev/null | awk 'NR==2 {printf "%d", $4/1024/1024}')
[ -n "${AVAIL:-}" ] || AVAIL=0
[ "$AVAIL" -ge 3 ] && good "磁盘剩 ${AVAIL}G" || bad "磁盘只剩 ${AVAIL}G，清一下"
UP_SEC=$(awk '{printf "%d", $1}' /proc/uptime)
[ "$UP_SEC" -gt 600 ] && good "开机 $((UP_SEC/60)) 分钟" || note "刚开机 $((UP_SEC/60)) 分钟，服务可能还没起完"

head_ "2. Docker"
if command -v docker >/dev/null 2>&1; then
  good "docker $(docker --version 2>/dev/null | awk '{print $3}' | tr -d ,)"
  if docker info >/dev/null 2>&1; then
    good "守护进程正常"
    DN=$(docker ps -q 2>/dev/null | wc -l)
    good "运行中容器 ${DN} 个"
  else
    bad "docker 守护进程没跑：systemctl status docker"
  fi
else
  bad "没装 docker"
fi
DC="docker compose"; docker compose version >/dev/null 2>&1 || DC="docker-compose"

head_ "3. 容器"
for c in astrbot snowluma; do
  STATE=$(docker inspect -f '{{.State.Status}}' "$c" 2>/dev/null || echo missing)
  REST=$(docker inspect -f '{{.RestartCount}}' "$c" 2>/dev/null || echo 0)
  case "$STATE" in
    running)
      if [ "${REST:-0}" -gt 5 ]; then
        note "$c 在跑，但重启过 ${REST} 次（可能内存不够或反复崩）"
      else
        good "$c 运行中（重启 ${REST} 次）"
      fi ;;
    missing) bad "$c 容器不存在，重跑 install.sh" ;;
    *) bad "$c 状态：$STATE" ;;
  esac
done

head_ "4. 端口"
check_port() {
  local p="$1" who="$2"
  if ss -lntp 2>/dev/null | awk '{print $4}' | grep -qE "[:.]${p}$"; then
    good "${p} 在监听（${who}）"
  else
    bad "${p} 没监听（${who}）"
  fi
}
PORT=$(python3 -c "import json;print(json.load(open('$DIR/panel/config.json'))['panel']['port'])" 2>/dev/null || echo 18990)
VNC=$(sed -n 's/^VNC_PORT=//p' "$DIR/.env" 2>/dev/null | head -1); VNC="${VNC:-6081}"
check_port "$PORT" "控制台"
check_port "$VNC" "扫码页"
check_port 6185 "AstrBot"

head_ "5. 控制台"
if systemctl is-active --quiet qqai-panel 2>/dev/null; then
  good "qqai-panel 运行中"
else
  bad "qqai-panel 没跑：journalctl -u qqai-panel -n 30"
fi
CODE=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/v2/" 2>/dev/null || echo 000)
case "$CODE" in
  200) good "首页返回 200" ;;
  401) good "首页返回 401（设了口令，正常）" ;;
  000) bad "连不上控制台" ;;
  *) note "首页返回 $CODE" ;;
esac

head_ "6. 机器人"
if docker exec astrbot test -f /AstrBot/data/cmd_config.json 2>/dev/null; then
  good "配置文件在"
else
  bad "缺少 /AstrBot/data/cmd_config.json"
fi
ERRS=$(docker logs --tail 300 astrbot 2>&1 | grep -cE "Traceback|ImportError|ModuleNotFoundError" || true)
[ "${ERRS:-0}" -eq 0 ] && good "最近 300 行日志没有报错" || note "日志里有 ${ERRS} 处报错：qqai logs 看细节"

head_ "7. QQ 版本锁"
if docker exec snowluma cat /app/.config/QQ/versions/config.json 2>/dev/null | grep -q '3\.2\.32'; then
  good "容器里的 QQ 是 3.2.32"
else
  note "读不到 QQ 版本，可能还没登录过"
fi
if docker exec snowluma grep -q qqpatch.gtimg.cn /etc/hosts 2>/dev/null; then
  good "热更新域名已屏蔽"
else
  note "热更新域名没屏蔽，执行 qqai freeze"
fi
if systemctl is-enabled --quiet qq-freeze.timer 2>/dev/null; then
  good "版本守护定时器开着"
else
  note "版本守护定时器关着，QQ 可能被升级"
fi

head_ "8. 磁盘占用"
du -sh "$DIR" 2>/dev/null | awk '{printf "  安装目录占 %s\n", $1}'
docker system df --format '  {{.Type}} 占 {{.Size}}，可回收 {{.Reclaimable}}' 2>/dev/null \
  | sed 's/^  Images/  镜像/; s/^  Containers/  容器/; s/^  Local Volumes/  数据卷/; s/^  Build Cache/  构建缓存/' 

printf '\n%s结果%s 通过 %s，警告 %s，失败 %s\n' "$B" "$N" "$PASS" "$WARN" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf '%s有硬故障，先修上面的 ✗%s\n' "$R" "$N"
  printf '日志：docker logs --tail 100 astrbot / journalctl -u qqai-panel -n 50\n\n'
  exit 1
elif [ "$WARN" -gt 0 ]; then
  printf '%s能用，但有 %s 处要注意%s\n\n' "$Y" "$WARN" "$N"
else
  printf '%s一切正常%s\n\n' "$G" "$N"
fi
