#!/bin/bash
# Mac 侧外部观察者: 经一条全新的 ssh 去 VPS 做端到端探测, 连续假死或持续变慢才重启隧道
# 参数(环境变量): VPS PORT LABEL PG_PORT SSH_BIN, 见同目录 *.watchdog.plist
# 部署: ~/bin/tunnel-watchdog-mac.sh (chmod 755), 由 launchd StartInterval=30 调用
set -u
VPS=${VPS:-root@43.156.49.59}
PORT=${PORT:-25432}          # VPS 上的隧道监听端口
PG_PORT=${PG_PORT:-5432}    # 本机 PostgreSQL
SSH_BIN=${SSH_BIN:-/usr/bin/ssh}
LABEL=${LABEL:-com.contentpipeline.db-tunnel-43}
STATE=$HOME/.tunnel-watchdog/$LABEL; mkdir -p "$STATE"
FAILS_NEEDED=3; COOLDOWN=300; MAX_PER_HOUR=3
ALERT_WEBHOOK=${ALERT_WEBHOOK:-}
log()   { echo "$(date '+%F %T') $*"; }
alert() { log "ALERT: $*"; [ -n "$ALERT_WEBHOOK" ] && curl -fsS -m 5 -H 'Content-Type: application/json' \
            -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"[mac tunnel $LABEL] $*\"}}" "$ALERT_WEBHOOK" >/dev/null 2>&1; return 0; }
setfails() { echo "$1" >"$STATE/fails"; }

# 判定"变慢": 丢失严重的隧道不一定假死, 而是 10 秒级超时与正常交替. 最近 WINDOW 次探测里有
# SLOW_IN_WINDOW 次往返 >= SLOW_MS, 同样重启. 健康时(北京)单次往返约 250ms.
SLOW_MS=${SLOW_MS:-3000}; SLOW_IN_WINDOW=${SLOW_IN_WINDOW:-5}; WINDOW=${WINDOW:-10}

# 隧道服务没在跑 => launchd 正在处理, 不干预
pid=$(launchctl list | awk -v l="$LABEL" '$3==l{print $1}')
{ [ -z "$pid" ] || [ "$pid" = "-" ]; } && { setfails 0; exit 0; }

# 本机 PG 自己都不通, 重启隧道没意义
exec 3<>/dev/tcp/127.0.0.1/$PG_PORT 2>/dev/null || { alert "本机 PostgreSQL 5432 不可连, 不动隧道"; setfails 0; exit 0; }
exec 3>&-

# 刚重启过的宽限期
now=$(date +%s); last=$(tail -n1 "$STATE/kicks" 2>/dev/null || echo 0)
[ $((now-last)) -lt 90 ] && exit 0

# 隧道 ssh 进程连 VPS:22 那条 TCP 已收字节. 丢包链路上探测会超时, 但存量连接仍在收发;
# 此时重启只会掐断所有在途查询(远端 worker 随之重启并判死在途 run), 丢包本身并不会好.
MIN_RX_BYTES=${MIN_RX_BYTES:-4096}   # 一次探测期间收到超过此值 => 隧道活着, 只是拥塞
# 拥塞豁免最多连续几次. 2026-12-14 21:29 起隧道已不通(14 上连库 3/3 超时), 但保活/重传仍有数 KB,
# 被无限期判"拥塞"不重启, 笔记本与 14 心跳全断. 超过上限就按失败处理.
MAX_CONGESTED_SKIPS=${MAX_CONGESTED_SKIPS:-3}
tunnel_rx() {
  local lp; lp=$(lsof -nP -a -p "$pid" -iTCP -sTCP:ESTABLISHED -Fn 2>/dev/null | sed -n 's/^n[^:]*:\([0-9]*\)->.*:22$/\1/p' | head -1)
  [ -n "$lp" ] && netstat -n -b -p tcp 2>/dev/null | awk -v p=".$lp" 'substr($4, length($4)-length(p)+1)==p {print $(NF-1); exit}'
}
rx0=$(tunnel_rx)
out=$($SSH_BIN -F /dev/null -o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 \
      -o ControlPath=none -o StrictHostKeyChecking=yes "$VPS" "TUNNEL_PORT=$PORT /usr/local/bin/tunnel-watchdog.sh probe" 2>&1); rc=$?
rx1=$(tunnel_rx)
flowing=""
case "$rx0$rx1" in *[!0-9]*|"") ;; *) [ $((rx1-rx0)) -ge "$MIN_RX_BYTES" ] && flowing=$((rx1-rx0)) ;; esac
if [ -n "$flowing" ] && [ "$rc" != 0 ] && [ "$rc" != 255 ] && [ "$rc" != 11 ]; then
  c=$(( $(cat "$STATE/congested" 2>/dev/null || echo 0) + 1 )); echo "$c" >"$STATE/congested"
  if [ "$c" -le "$MAX_CONGESTED_SKIPS" ]; then
    log "探测失败 rc=$rc 但隧道仍在收数据(+${flowing}B), 判为链路拥塞, 不重启 ($c/$MAX_CONGESTED_SKIPS)"; setfails 0; exit 0
  fi
  log "已连续 $c 次探测失败且只收到零星数据(+${flowing}B), 不再按拥塞豁免"
  flowing=""; setfails $((FAILS_NEEDED-1))
fi
why=""
case $rc in
  0)   setfails 0; echo 0 >"$STATE/congested" ;;
  255) log "VPS 不可达(ssh: $out) - 网络问题, 不重启隧道"; setfails 0; exit 0 ;;  # 探测本身失败 ≠ 隧道假死, 且打断"连续"
  11)  log "隧道在但对端立即关闭(Mac 本地 PG 拒绝?)"; setfails 0; exit 0 ;;
  *)   n=$(( $(cat "$STATE/fails" 2>/dev/null || echo 0) + 1 )); setfails $n
       log "端到端探测失败 rc=$rc ($n/$FAILS_NEEDED)"
       [ $n -lt $FAILS_NEEDED ] && exit 0; why="连续 $n 次探测失败(最后一次 rc=$rc)" ;;
esac
# probe 在 stdout 报告往返毫秒数
if [ "$rc" = 0 ] && ms=$(echo "$out" | tr -d '[:space:]') && [ -n "$ms" ] && [ "$ms" = "${ms//[^0-9]/}" ]; then
  echo "$(date +%s) $ms" >>"$STATE/lat"
  tail -n "$WINDOW" "$STATE/lat" >"$STATE/lat.tmp" && mv "$STATE/lat.tmp" "$STATE/lat"
  slow=$(awk -v t="$SLOW_MS" '$2>=t' "$STATE/lat" | wc -l | tr -d ' ')
  [ "$slow" -ge "$SLOW_IN_WINDOW" ] && why="最近 $WINDOW 次探测中 $slow 次往返 >= ${SLOW_MS}ms"
fi
[ -n "$why" ] || exit 0
[ -n "$flowing" ] && { log "$why, 但隧道仍在收数据(+${flowing}B), 判为链路拥塞, 不重启"; exit 0; }

recent=$(awk -v t=$((now-3600)) '$1>t' "$STATE/kicks" 2>/dev/null | wc -l)
[ "$recent" -ge $MAX_PER_HOUR ] && { alert "1 小时内已重启 $recent 次, 熔断, 请人工介入"; exit 0; }
[ $((now-last)) -lt $COOLDOWN ] && { log "冷却中"; exit 0; }

echo "$now" >>"$STATE/kicks"; setfails 0; echo 0 >"$STATE/congested"
launchctl kickstart -k "gui/$(id -u)/$LABEL" && alert "$why, 已重启隧道 $LABEL"
