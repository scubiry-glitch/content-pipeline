#!/bin/bash
# Mac 侧外部观察者: 经一条全新的 ssh 去 VPS 做端到端探测, 连续假死才重启隧道
# 部署: ~/bin/tunnel-watchdog-mac.sh (chmod 755), 由 launchd StartInterval=30 调用
set -u
VPS=${VPS:-root@43.156.49.59}
LABEL=${LABEL:-com.contentpipeline.db-tunnel-43}
STATE=$HOME/.tunnel-watchdog/$LABEL; mkdir -p "$STATE"
FAILS_NEEDED=3; COOLDOWN=300; MAX_PER_HOUR=3
ALERT_WEBHOOK=${ALERT_WEBHOOK:-}
log()   { echo "$(date '+%F %T') $*"; }
alert() { log "ALERT: $*"; [ -n "$ALERT_WEBHOOK" ] && curl -fsS -m 5 -H 'Content-Type: application/json' \
            -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"[mac tunnel $LABEL] $*\"}}" "$ALERT_WEBHOOK" >/dev/null 2>&1; return 0; }
setfails() { echo "$1" >"$STATE/fails"; }

# 隧道服务没在跑 => launchd 正在处理, 不干预
pid=$(launchctl list | awk -v l="$LABEL" '$3==l{print $1}')
{ [ -z "$pid" ] || [ "$pid" = "-" ]; } && { setfails 0; exit 0; }

# 本机 PG 自己都不通, 重启隧道没意义
exec 3<>/dev/tcp/127.0.0.1/5432 2>/dev/null || { alert "本机 PostgreSQL 5432 不可连, 不动隧道"; setfails 0; exit 0; }
exec 3>&-

# 刚重启过的宽限期
now=$(date +%s); last=$(tail -n1 "$STATE/kicks" 2>/dev/null || echo 0)
[ $((now-last)) -lt 90 ] && exit 0

out=$(/usr/bin/ssh -F /dev/null -o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 \
      -o ControlPath=none -o StrictHostKeyChecking=yes "$VPS" '/usr/local/bin/tunnel-watchdog.sh probe' 2>&1); rc=$?
case $rc in
  0)   setfails 0; exit 0 ;;
  255) log "VPS 不可达(ssh: $out) - 网络问题, 不重启隧道"; exit 0 ;;   # 探测本身失败 ≠ 隧道假死
  11)  log "隧道在但对端立即关闭(Mac 本地 PG 拒绝?)"; setfails 0; exit 0 ;;
esac
n=$(( $(cat "$STATE/fails" 2>/dev/null || echo 0) + 1 )); setfails $n
log "端到端探测失败 rc=$rc ($n/$FAILS_NEEDED)"
[ $n -lt $FAILS_NEEDED ] && exit 0

recent=$(awk -v t=$((now-3600)) '$1>t' "$STATE/kicks" 2>/dev/null | wc -l)
[ "$recent" -ge $MAX_PER_HOUR ] && { alert "1 小时内已重启 $recent 次, 熔断, 请人工介入"; exit 0; }
[ $((now-last)) -lt $COOLDOWN ] && { log "冷却中"; exit 0; }

echo "$now" >>"$STATE/kicks"; setfails 0
launchctl kickstart -k "gui/$(id -u)/$LABEL" && alert "端到端假死, 已重启隧道 $LABEL (rc=$rc)"
