#!/bin/bash
# 可控停止：graceful = 处理完在途票后退出；immediate = 释放租约立即退出。
# 只影响本批次（runner 只处理 20261208-laptop 工单）。
cd "$HOME/worker/quality-review-runner"
MODE="${1:-graceful}"
if [ "$MODE" = "immediate" ]; then echo immediate > STOP; else touch STOP; fi
echo "STOP ($MODE) set; waiting for exit..."
# pgrep 自匹配陷阱：本脚本命令行含 runner.ts 字样（经 bash -c 展开时），改用
# 精确匹配 tsx 实际进程并排除 caffeinate 自身；先取 PID 再判断。
PIDS="$(pgrep -f 'tsx .*quality-review-runner/runner\.ts' 2>/dev/null)"
for i in $(seq 1 60); do
  if [ -z "$PIDS" ] || ! kill -0 $PIDS 2>/dev/null; then
    echo "runner stopped"
    # launchd KeepAlive 会 0.5s 内重生：确认退出后注销服务，防重生抖动
    launchctl bootout "gui/$(id -u)/com.mn.quality-review-runner" 2>/dev/null
    rm -f STOP
    exit 0
  fi
  sleep 2
done
echo "still running after 120s — check runner.log"
