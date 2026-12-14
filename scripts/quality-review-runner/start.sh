#!/bin/bash
# 启动/重启 runner（launchd 常驻）。清除 STOP 文件后引导服务。
cd "$HOME/worker/quality-review-runner"
rm -f STOP
launchctl bootout gui/$(id -u)/com.mn.quality-review-runner 2>/dev/null
launchctl bootstrap gui/$(id -u) "$PWD/com.mn.quality-review-runner.plist" && echo "runner started"
sleep 2
launchctl list | grep quality-review || true
