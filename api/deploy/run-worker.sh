#!/bin/bash
export PATH="$HOME/.nvm/versions/node/v22.22.2/bin:$PATH"
cd "$HOME/worker/content-pipeline/api"
# caffeinate -i：worker 运行期间阻止系统闲置休眠；退出后由 launchd 重启
exec caffeinate -i npx tsx src/server.ts
