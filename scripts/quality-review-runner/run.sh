#!/bin/bash
# quality-review-runner 启动脚本（launchd 调用；也可手动前台运行）
# 不 source worker.env 全量（避免智谱遗留网关变量进入本进程环境）；
# DB_* 由 runner.ts 自行从 worker.env 读取。
export PATH="$HOME/.nvm/versions/node/v22.22.2/bin:$PATH"
export HOST="${HOST:-laptop}"
# 长会议一次全文审读可能超过 10 分钟默认值；对齐生产 worker 的 25 分钟上限
export MN_STAGED_CLAUDE_TIMEOUT_MS="${MN_STAGED_CLAUDE_TIMEOUT_MS:-1500000}"
# staged 修复消费者：LLM 走 Bella wrapper（provider=claude-cli），关闭跨会议 replay/backfill
export MN_STAGED_LLM="${MN_STAGED_LLM:-claude-cli}"
export MN_STAGED_REPLAY_MAX="${MN_STAGED_REPLAY_MAX:-0}"
cd "$HOME/worker/quality-review-runner"
exec caffeinate -i "$HOME/worker/content-pipeline/api/node_modules/.bin/tsx" \
  "$HOME/worker/quality-review-runner/runner.ts"
