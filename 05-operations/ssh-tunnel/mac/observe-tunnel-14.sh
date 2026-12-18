#!/bin/bash
# 只观察北京 15432。绝不重启客户端，不记录 SSH 原始输出。
set -u
out=$("${SSH_BIN:-/usr/bin/ssh}" -F /dev/null -o BatchMode=yes -o ConnectTimeout=8 \
  -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -o ControlPath=none \
  -o StrictHostKeyChecking=yes "$VPS" \
  'TUNNEL_PORT=15432 /usr/local/bin/tunnel-watchdog.sh probe' 2>/dev/null)
rc=$?
case "$out" in ''|*[!0-9]*) out=- ;; esac
printf '%s rc=%d ms=%s\n' "$(date '+%F %T')" "$rc" "$out"
