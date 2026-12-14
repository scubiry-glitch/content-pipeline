#!/bin/bash
# 用桩替换 ssh / launchctl / 本机 PG，验证 Mac 侧看门狗的判定。不碰真实隧道。
# 运行: bash 05-operations/ssh-tunnel/mac/tunnel-watchdog-mac.test.sh
set -u
cd "$(dirname "$0")"
SCRIPT=$PWD/tunnel-watchdog-mac.sh
ROOT=$(mktemp -d); trap 'kill $PG_LISTENER 2>/dev/null; wait $PG_LISTENER 2>/dev/null; [ "${KEEP:-}" = 1 ] && echo "ROOT=$ROOT" || rm -rf "$ROOT"' EXIT
export HOME=$ROOT/home; mkdir -p "$HOME" "$ROOT/bin"
export PATH=$ROOT/bin:$PATH
export LABEL=com.contentpipeline.db-tunnel-14 VPS=root@stub.example PORT=15432 PG_PORT=15499
export SSH_BIN=$ROOT/bin/ssh   # 必须指向桩，否则会去连真实主机

# 本机 PG 的替身：常驻监听、只连不答，脚本只做 TCP 连通检查（macOS 的 nc -l 只服务一个连接，不能用）
python3 -c '
import socket,sys
s=socket.socket(); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
s.bind(("127.0.0.1",int(sys.argv[1]))); s.listen(16)
while True:
    c,_=s.accept(); c.close()' "$PG_PORT" >/dev/null 2>&1 & PG_LISTENER=$!
sleep 0.5

fail=0; passed=0
ok()   { passed=$((passed+1)); echo "  ok   $1"; }
bad()  { fail=$((fail+1)); echo "  FAIL $1"; }
# 每次用例重新开始：清状态、清桩
reset() {
  rm -rf "$HOME/.tunnel-watchdog" "$ROOT/kicks.log" "$ROOT/ssh-seq" "$ROOT/ssh-calls" "$ROOT/rx"
  echo "${RX_STEP:-0}" >"$ROOT/rx-step"
  echo "${LAUNCHD_PID:-4242}" >"$ROOT/launchd-pid"
}
# 桩 ssh：按 "退出码 毫秒" 序列依次返回，只输出毫秒
cat >"$ROOT/bin/ssh" <<EOF
#!/bin/bash
n=\$(( \$(cat "$ROOT/ssh-calls" 2>/dev/null || echo 0) + 1 )); echo "\$n" >"$ROOT/ssh-calls"
set -- \$(sed -n "\${n}p" "$ROOT/ssh-seq")
echo "\$2"; exit "\$1"
EOF
# 桩 launchctl：list 报告隧道在跑；kickstart 记录到 kicks.log
cat >"$ROOT/bin/launchctl" <<EOF
#!/bin/bash
case "\$1" in
  list) echo "\$(cat "$ROOT/launchd-pid")	0	$LABEL" ;;
  kickstart) [ "\$2" = "-k" ] && [ "\$3" = "gui/\$(id -u)/$LABEL" ] || { echo "bad kickstart args: \$*" >&2; exit 9; }
             echo "\$(date +%s)" >>"$ROOT/kicks.log" ;;
esac
EOF
# 桩 lsof / netstat：隧道进程连 VPS:22 的那条 TCP；每读一次已收字节按 rx-step 增长
cat >"$ROOT/bin/lsof" <<'EOF'
#!/bin/bash
echo p4242; echo 'n192.168.1.2:50001->203.0.113.1:22'
EOF
cat >"$ROOT/bin/netstat" <<EOF
#!/bin/bash
rx=\$(( \$(cat "$ROOT/rx" 2>/dev/null || echo 1000) + \$(cat "$ROOT/rx-step") )); echo "\$rx" >"$ROOT/rx"
echo "tcp4       0      0  192.168.1.2.50001      203.0.113.1.22         ESTABLISHED  \$rx  777"
EOF
chmod +x "$ROOT/bin/ssh" "$ROOT/bin/launchctl" "$ROOT/bin/lsof" "$ROOT/bin/netstat"
seq_lines() { : >"$ROOT/ssh-seq"; for l in "$@"; do echo "$l" >>"$ROOT/ssh-seq"; done; }
# 跑 count 次探测；返回期间重启次数
run() { local count=$1 i; for ((i=0;i<count;i++)); do bash "$SCRIPT" >>"$ROOT/out.log" 2>&1; done
        kicks; }
kicks() { [ -f "$ROOT/kicks.log" ] && wc -l <"$ROOT/kicks.log" | tr -d ' ' || echo 0; }
ST=$HOME/.tunnel-watchdog/$LABEL

echo "健康隧道"
reset; seq_lines "0 240" "0 300" "0 210"; [ "$(run 3)" = 0 ] && ok "全通不重启" || bad "全通不应重启"
{ [ -f "$ST/lat" ] && grep -q . "$ST/lat"; } && [ "$(wc -l <"$ST/lat" | tr -d ' ')" = 3 ] && ok "记录每次时延" || bad "未记录时延"

echo "完全假死"
reset; seq_lines "10 6000" "10 6000" "0 200" "10 6000" "10 6000"; [ "$(run 5)" = 0 ] && ok "连续不足 3 次不重启" || bad "连续不足 3 次就重启了"
reset; seq_lines "10 6000" "10 6000" "10 6000" "10 6000" "10 6000"; [ "$(run 5)" = 1 ] && ok "连续 3 次假死重启一次" || bad "连续假死应重启一次，实际 $(kicks)"

echo "变慢（今天的故障形态）"
reset; seq_lines "0 3500" "0 200" "0 3500" "0 200" "0 3500" "0 200" "0 3500" "0 200" "0 3500"
[ "$(run 8)" = 0 ] && ok "10 次窗口内 4 次慢不重启" || bad "4 次慢不应重启"
[ "$(run 1)" = 1 ] && ok "窗口内第 5 次慢即重启" || bad "5 次慢应重启，实际 $(kicks)"
reset; seq_lines "0 900" "0 1200" "0 800" "0 1500" "0 700" "0 1100" "0 900" "0 1300" "0 800" "0 1000" "0 1200"
[ "$(run 11)" = 0 ] && ok "1 秒级抖动不重启" || bad "轻微抖动不应重启"
reset; seq_lines "0 3500" "0 3500" "0 3500" "0 3500" "0 3500" "0 3500" "0 3500" "0 3500" "0 3500" "0 3500" "0 200" "0 200" "0 200" "0 200" "0 200" "0 200"
[ "$(run 16)" = 1 ] && ok "恢复后不再重复重启" || bad "恢复后重启次数应为 1，实际 $(kicks)"

echo "探测自身失败不等于隧道坏"
reset; seq_lines "255 0" "255 0" "255 0" "255 0"; [ "$(run 4)" = 0 ] && ok "VPS ssh 不可达不重启" || bad "ssh 不可达不应重启"
reset; seq_lines "11 5" "11 5" "11 5" "11 5"; [ "$(run 4)" = 0 ] && ok "对端立即关闭不重启" || bad "对端拒绝不应重启"
reset; seq_lines "10 6000" "10 6000" "255 0" "10 6000" "10 6000"; [ "$(run 5)" = 0 ] && ok "中间一次不可达会清零连续计数" || bad "不可达应清零连续计数"

echo "限流"
reset; mkdir -p "$ST"; echo $(( $(date +%s) - 100 )) >"$ST/kicks"; seq_lines "10 6000" "10 6000" "10 6000" "10 6000"
[ "$(run 4)" = 0 ] && grep -q "冷却" "$ROOT/out.log" && ok "冷却期内不重启" || bad "冷却期内不应重启"
reset; mkdir -p "$ST"; N=$(date +%s); printf '%s\n' $((N-1000)) $((N-1100)) $((N-1200)) >"$ST/kicks"; seq_lines "10 6000" "10 6000" "10 6000" "10 6000"
[ "$(run 4)" = 0 ] && grep -q "熔断" "$ROOT/out.log" && ok "1 小时内满 3 次后熔断" || bad "熔断未生效"
reset; mkdir -p "$ST"; echo $(( $(date +%s) - 10 )) >"$ST/kicks"; seq_lines "10 6000" "10 6000" "10 6000" "10 6000"
[ "$(run 4)" = 0 ] && ok "刚重启 90 秒内不再探测" || bad "宽限期内不应重启"

echo "丢包链路：探测超时但隧道仍在收数据"
reset; echo 20000 >"$ROOT/rx-step"; seq_lines "10 6000" "10 6000" "10 6000" "10 6000"
[ "$(run 3)" = 0 ] && grep -q "链路拥塞" "$ROOT/out.log" && ok "在收数据时假死探测前 3 次不重启" || bad "在收数据时前 3 次不应重启，实际 $(kicks)"
[ "$(run 1)" = 1 ] && grep -q "不再按拥塞豁免" "$ROOT/out.log" && ok "拥塞豁免用完（第 4 次）即重启" || bad "豁免用完应重启，实际 $(kicks)"
reset; echo 20000 >"$ROOT/rx-step"; seq_lines "10 6000" "10 6000" "10 6000" "0 200" "10 6000" "10 6000" "10 6000"
[ "$(run 7)" = 0 ] && ok "中间一次探测成功会清零拥塞计数" || bad "探测成功应清零拥塞计数，实际 $(kicks)"
reset; echo 20000 >"$ROOT/rx-step"; seq_lines "0 3500" "0 3500" "0 3500" "0 3500" "0 3500" "0 3500"
[ "$(run 6)" = 0 ] && ok "在收数据时变慢不重启" || bad "在收数据时变慢不应重启，实际 $(kicks)"
reset; echo 100 >"$ROOT/rx-step"; seq_lines "10 6000" "10 6000" "10 6000"
[ "$(run 3)" = 1 ] && ok "只有保活小包时照常重启" || bad "仅保活流量应重启，实际 $(kicks)"

echo "隧道服务不在跑"
reset; echo - >"$ROOT/launchd-pid"; seq_lines "10 6000" "10 6000" "10 6000"; [ "$(run 3)" = 0 ] && [ ! -e "$ROOT/ssh-calls" ] && ok "launchd 自己在处理，不探测不重启" || bad "隧道不在跑时不应探测或重启"

echo; echo "passed=$passed failed=$fail"; exit $((fail > 0))
