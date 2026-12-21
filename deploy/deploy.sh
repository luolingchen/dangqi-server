#!/usr/bin/env bash
# 服务器上一键部署脚本（Docker Compose 方式）
# 用法：在项目根目录执行  bash deploy/deploy.sh
# 前提：服务器已装好 docker 与 docker compose 插件；deploy/.env 已填好
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  echo "[deploy] 未找到 docker，请先安装 Docker（或改用裸机部署，见 README）" >&2
  exit 1
fi
if docker compose version >/dev/null 2>&1; then
  DC="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  DC="docker-compose"
else
  echo "[deploy] 未找到 docker compose，请安装 docker-compose-plugin" >&2
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "[deploy] 已从 .env.example 生成 deploy/.env —— 请先按需修改（DOMAIN / HTTP_PORT / SUPABASE_*）后再重新执行本脚本" >&2
  exit 2
fi

echo "[deploy] 构建并启动（$DC）…"
$DC up -d --build

echo "[deploy] 等待健康检查…"
for i in $(seq 1 20); do
  if $DC exec -T api node -e "fetch('http://127.0.0.1:8080/api/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    echo "[deploy] API 健康检查通过"
    break
  fi
  sleep 1
done

$DC ps
echo "[deploy] 完成。查看日志：$DC logs -f api"
