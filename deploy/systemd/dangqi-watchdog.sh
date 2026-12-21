#!/usr/bin/env bash
# 健康探活看门狗（裸机 / systemd 部署用）：配合 dangqi-watchdog.timer 每分钟跑一次
# 逻辑：请求 /api/healthz；成功 → 清零失败计数；失败连续达到 WATCHDOG_MAX_FAIL 次（默认 3，即约 3 分钟）→ systemctl restart dangqi-api
# 环境变量：PORT（后端端口，默认 8080）、WATCHDOG_UNIT（systemd 单元名，默认 dangqi-api）、WATCHDOG_MAX_FAIL、WATCHDOG_STATE、WATCHDOG_URL
set -u
URL="${WATCHDOG_URL:-http://127.0.0.1:${PORT:-8080}/api/healthz}"
STATE="${WATCHDOG_STATE:-/tmp/dangqi-watchdog.fails}"
UNIT="${WATCHDOG_UNIT:-dangqi-api}"
MAX_FAIL="${WATCHDOG_MAX_FAIL:-3}"

if curl -fsS -m 5 "$URL" >/dev/null 2>&1; then
  rm -f "$STATE"
  exit 0
fi

n=$(cat "$STATE" 2>/dev/null || echo 0)
case "$n" in ''|*[!0-9]*) n=0 ;; esac
n=$((n + 1))
echo "$n" > "$STATE"
logger -t dangqi-watchdog "healthz 失败 ${n}/${MAX_FAIL}（${URL}）" 2>/dev/null || true

if [ "$n" -ge "$MAX_FAIL" ]; then
  logger -t dangqi-watchdog "连续 ${n} 次探活失败，重启 ${UNIT}" 2>/dev/null || true
  systemctl restart "$UNIT" || true
  rm -f "$STATE"
fi
exit 0
