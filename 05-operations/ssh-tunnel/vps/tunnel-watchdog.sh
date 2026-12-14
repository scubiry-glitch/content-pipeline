#!/usr/bin/env bash
# 部署位置: VPS /usr/local/bin/tunnel-watchdog.sh  (chmod 755)
#   tunnel-watchdog.sh probe   单次端到端探测(也供 Mac 侧远程调用)
#   tunnel-watchdog.sh check   由 systemd timer 每 20s 调用: 连续 N 次"挂起"才恢复
# probe 退出码: 0=通  10=握手成功但无应答(假死)  11=对端立刻关闭(隧道在,Mac 本地 PG/目标拒绝)  12=无监听
# probe 始终往 stdout 打印本次耗时(毫秒), 供 Mac 侧判断"变慢"
set -u
PORT=${TUNNEL_PORT:-25432}
TIMEOUT_BIN=${TIMEOUT_BIN:-timeout}
STATE_DIR=/var/lib/tunnel-watchdog
LOG_DIR=/var/log/tunnel-watchdog
FAILS_NEEDED=3          # 连续 3 次(≈60s)假死才动手
COOLDOWN=180            # 两次恢复之间至少间隔 180s
MAX_PER_HOUR=4          # 每小时最多恢复 4 次, 超过只告警(熔断, 防重启风暴)
ALERT_WEBHOOK=${ALERT_WEBHOOK:-}

log()   { echo "$(date '+%F %T') $*"; }
alert() { log "ALERT: $*"; [ -n "$ALERT_WEBHOOK" ] && curl -fsS -m 5 -H 'Content-Type: application/json' \
            -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"[tunnel:$PORT] $*\"}}" "$ALERT_WEBHOOK" >/dev/null 2>&1; return 0; }

probe() {
  # 发 PostgreSQL SSLRequest(8 字节), 任何服务端都会立刻回 1 字节 'S' 或 'N'
  local t0 rc=0; t0=$(date +%s%3N)
  $TIMEOUT_BIN 12 bash -c '
    { exec 3<>/dev/tcp/127.0.0.1/'"$PORT"'; } 2>/dev/null || exit 12
    printf "\x00\x00\x00\x08\x04\xd2\x16\x2f" >&3 || exit 11
    t0=$SECONDS; IFS= read -r -n1 -t 6 -u 3 _; rc=$?
    if [ $rc -eq 0 ]; then exit 0; elif [ $rc -gt 128 ] || [ $((SECONDS-t0)) -ge 5 ]; then exit 10; else exit 11; fi'
  rc=$?; [ $rc -eq 124 ] && rc=10
  echo $(( $(date +%s%3N) - t0 )); return $rc
}

# 只认"持有该端口监听的那个 sshd 会话进程", 绝不碰 sshd 主进程
find_owner() {
  local pids pid
  pids=$(ss -Hltnp "sport = :$PORT" 2>/dev/null | grep -oP 'pid=\K[0-9]+' | sort -u)
  [ "$(printf '%s\n' "$pids" | grep -c .)" -eq 1 ] || return 1
  pid=$pids
  [ "$(cat /proc/$pid/comm 2>/dev/null)" = sshd ] || return 1
  [ "$pid" != "$(cat /run/sshd.pid 2>/dev/null)" ] || return 1
  echo "$pid"
}

snapshot() {  # 杀之前留证据, 用来定位根因
  local pid=$1 f="$LOG_DIR/snap-$(date +%Y%m%d-%H%M%S)-$1.txt"
  {
    echo "## listener (Recv-Q=accept队列积压, 非0 => sshd 不再 accept)"; ss -ltn "sport = :$PORT"
    echo "## fd 数 / 上限"; ls /proc/$pid/fd 2>/dev/null | wc -l; grep 'open files' /proc/$pid/limits
    echo "## 该 sshd 的 tcp 连接"; ss -tinpe 2>/dev/null | grep -A1 "pid=$pid," | head -80
    echo "## sshd 日志"; journalctl -t sshd -n 80 --no-pager 2>/dev/null
  } >"$f" 2>&1
  log "snapshot -> $f"
}

check() {
  mkdir -p "$STATE_DIR" "$LOG_DIR"
  exec 9>"$STATE_DIR/lock"; flock -n 9 || exit 0
  local FAILS="$STATE_DIR/fails" KILLS="$STATE_DIR/kills"
  probe; local rc=$?
  if [ $rc -ne 10 ]; then
    [ $rc -ne 0 ] && log "probe rc=$rc (非假死, 不动作)"
    echo 0 >"$FAILS"; exit 0
  fi
  local n=$(( $(cat "$FAILS" 2>/dev/null || echo 0) + 1 )); echo $n >"$FAILS"
  log "probe 假死 $n/$FAILS_NEEDED"
  [ $n -lt $FAILS_NEEDED ] && exit 0

  local now last recent pid
  now=$(date +%s); last=$(tail -n1 "$KILLS" 2>/dev/null || echo 0)
  [ $((now-last)) -lt $COOLDOWN ] && { log "冷却中, 跳过"; exit 0; }
  recent=$(awk -v t=$((now-3600)) '$1>t' "$KILLS" 2>/dev/null | wc -l)
  [ "$recent" -ge $MAX_PER_HOUR ] && { alert "1 小时内已自动恢复 $recent 次, 熔断, 请人工介入"; exit 0; }

  pid=$(find_owner) || { alert "假死但找不到唯一的 sshd 会话进程, 未动作"; exit 0; }
  snapshot "$pid"
  kill -TERM "$pid"; sleep 5; kill -0 "$pid" 2>/dev/null && kill -KILL "$pid"
  echo "$now" >>"$KILLS"; echo 0 >"$FAILS"
  alert "检测到假死, 已终止 sshd 会话 pid=$pid, 等待 Mac 重连"
}

case "${1:-}" in
  probe) probe; exit $? ;;
  check) check ;;
  *) echo "usage: $0 probe|check" >&2; exit 2 ;;
esac
