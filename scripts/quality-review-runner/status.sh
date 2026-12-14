#!/bin/bash
# 状态：进程/队列计数（无任何内容输出）
cd "$HOME/worker/quality-review-runner"
echo "== process =="; pgrep -fl "quality-review-runner/runner.ts" || echo "not running"
echo "== queue =="
set -a; source "$HOME/worker/worker.env"; set +a; export PGPASSWORD="$DB_PASSWORD"
psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -At -c "
SELECT state||': '||count(*) FROM mn_archive_quality.reviews
 WHERE batch_id='20261208-laptop' AND workspace_id='61307c1b-f493-45d2-803d-1250ad26c14c'
 GROUP BY state ORDER BY state;"
echo "== last log lines =="; tail -8 runner.log 2>/dev/null
