#!/usr/bin/env bash
# 守着 QQ 版本：变了就还原，别让 SnowLuma 因为 QQ 升级而失效。
# 由 qq-freeze.timer 每 30 分钟跑一次。
set -u
DIR="${1:-/opt/qqai}"
PIN="3.2.32-52194"
C=snowluma
LOG=/var/log/qq-freeze.log
mkdir -p "$(dirname "$LOG")"

docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null | grep -q true || exit 0

# 1) 容器重启后 docker 会重写 /etc/hosts，补回热更新黑洞
if ! docker exec "$C" grep -q "qqpatch.gtimg.cn" /etc/hosts 2>/dev/null; then
  docker exec "$C" sh -c 'printf "\n0.0.0.0 qqpatch.gtimg.cn\n0.0.0.0 downv6.qq.com\n" >> /etc/hosts' \
    && echo "$(date '+%F %T') hosts block restored" >> "$LOG"
fi

CUR=$(docker exec "$C" cat /app/.config/QQ/versions/config.json 2>/dev/null \
      | sed -n 's/.*"curVersion": *"\([^"]*\)".*/\1/p')

if [ -n "${CUR:-}" ] && [ "$CUR" != "$PIN" ]; then
  echo "$(date '+%F %T') ALERT qq version changed: $PIN -> $CUR，开始还原" >> "$LOG"
  # 写入版本配置，指回固定版本
  docker exec "$C" sh -c "cat > /app/.config/QQ/versions/config.json <<EOF
{\"baseVersion\":\"$PIN\",\"curVersion\":\"$PIN\",\"prevVersion\":\"\",\"onErrorVersions\":[],\"buildId\":\"52194\",\"unzipRetryCount\":0,\"readyVersion\":\"\",\"readyInstaller\":\"\"}
EOF" 2>/dev/null
  # 程序目录若被换，从原始包重铺
  if [ -f "$DIR/qq-src/QQ-$PIN-linux-x64.tar.gz" ]; then
    if ! docker exec "$C" /opt/QQ/qq --version 2>/dev/null | grep -q "3.2.32"; then
      rm -rf "$DIR/snowluma/qq"/*
      tar -xzf "$DIR/qq-src/QQ-$PIN-linux-x64.tar.gz" -C "$DIR/snowluma/qq"
      chown -R 1000:1000 "$DIR/snowluma/qq" 2>/dev/null || true
      echo "$(date '+%F %T') restored /opt/QQ from archive" >> "$LOG"
      docker restart "$C" >/dev/null 2>&1
    fi
  fi
fi

# 2) 清掉已下载但没应用的其它版本目录
for d in $(docker exec "$C" sh -c 'ls -d /app/.config/QQ/versions/3.* 2>/dev/null'); do
  case "$d" in
    *"$PIN"*) continue ;;
  esac
  docker exec "$C" rm -rf "$d" 2>/dev/null && \
    echo "$(date '+%F %T') removed staged update: $d" >> "$LOG"
done

exit 0
