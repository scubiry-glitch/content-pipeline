#!/usr/bin/env bash
# 起一个一次性的测试数据库（ADR-007 G0.3）。需要本机 Docker。
# 用法：npm run test:db:up        → 启动并打印要 export 的 TEST_DATABASE_URL
#       npm run test:db:down      → 删除容器（数据不保留）
# 镜像自带 pgvector；pg_trgm / citext 是 PostgreSQL 自带 contrib，测试库以超级用户连接可直接 CREATE EXTENSION。
set -euo pipefail

NAME="${TEST_DB_CONTAINER:-content-pipeline-test-db}"
PORT="${TEST_DB_PORT:-54329}"
IMAGE="${TEST_DB_IMAGE:-pgvector/pgvector:pg16}"

cmd="${1:-up}"
case "$cmd" in
  up)
    if docker container inspect "$NAME" >/dev/null 2>&1; then
      echo "容器 $NAME 已存在，复用"
    else
      docker run -d --name "$NAME" -p "${PORT}:5432" \
        -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=postgres \
        "$IMAGE" >/dev/null
      echo "已启动 $NAME（$IMAGE）"
    fi
    for i in $(seq 1 30); do
      docker exec "$NAME" pg_isready -U test -d postgres >/dev/null 2>&1 && break
      sleep 1
      [ "$i" = 30 ] && { echo "数据库 30 秒内未就绪"; exit 1; }
    done
    echo
    echo "export TEST_DATABASE_URL=postgres://test:test@localhost:${PORT}/postgres"
    echo "npm run test:integration"
    ;;
  down)
    docker rm -f "$NAME" >/dev/null 2>&1 && echo "已删除 $NAME" || echo "$NAME 不存在"
    ;;
  *)
    echo "用法: $0 [up|down]" >&2; exit 2 ;;
esac
