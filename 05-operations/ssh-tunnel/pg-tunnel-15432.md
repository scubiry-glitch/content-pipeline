# 北京 PostgreSQL 反向隧道的检查与切换

仅适用于 Mini 的 `com.contentpipeline.db-tunnel-14` 和北京的 `127.0.0.1:15432`。不改北京 sshd 全局配置、信笺 15433 或旧 43 的服务。部署和回滚均涉及运行环境，需按项目约定取得授权。重载 14 号 SSH 客户端会断开在途请求，需选空闲时段。

## 谁负责恢复

Mini 的 launchd 在 SSH 退出后重连，专用观察脚本每 30 秒经独立 SSH 调用原有的 `tunnel-watchdog.sh probe`，只记录时间、退出码和耗时。北京的专用 timer 每 20 秒检查一次，默认仅观察。**只有北京可主动终止卡死会话。** 不给 15432 启用通用 `tunnel-watchdog.sh check`。

北京的恢复条件如下。

- 只连接本机 15432，发送 8 字节 PostgreSQL SSLRequest。只有成功发出请求后等待 8 秒仍无响应才累计。慢成功、拒绝、连接超时、立即关闭、错误字节都清零。
- 连续 4 轮，轮间距 15–30 秒，同一监听进程、启动时间、监听和 SSH 传输套接字 inode。任何方向 SSH 累计确认或收到至少 4096 字节就中止当轮或重新计数。少量保活包可通过。
- 进程必须是主 sshd 的直接子进程，标题为 `sshd: root` 或 `sshd: root@notty`，无子进程，独占指定监听，未持有其他监听。只允许一个来自 SSH 端口 22 的传输连接，以及 15432 的本地客户端。缺少可核实的信息就跳过。
- 达到门槛后先打开 pidfd，再探测一次并重新核对上述条件。仅通过 pidfd 发 SIGTERM。冷却 300 秒，每个滚动小时至多 3 次尝试，状态由 systemd 保留在本次开机的 `/run/pg-tunnel-15432`。

理想情况下，4 轮加末次确认约需 76–96 秒，再由 launchd 重连。约两分钟是典型目标。持续断网、SSH 仍有进展、数据库卡顿、无法确认归属、进程不响应 TERM 或进入限流均可能超出该时间。SSLRequest 成功仅证明 PostgreSQL 协议有响应，不能证明 SQL 查询成功。

## 切换顺序

1. **先在北京观察。** 确认 Linux、Python 3.9+ 支持 `os.pidfd_open` 和 `signal.pidfd_send_signal`，存在 `/usr/bin/ss`、`/run/sshd.pid`。检查没有旧的修复配置或其他针对 15432 的主动看门狗。以 root 在已传入北京的本目录执行以下命令。

   ```sh
   install -D -m 0644 vps/pg_tunnel_guard.py /usr/local/libexec/pg_tunnel_guard.py
   install -m 0644 vps/pg-tunnel-15432.service vps/pg-tunnel-15432.timer /etc/systemd/system/
   systemd-analyze verify /etc/systemd/system/pg-tunnel-15432.service /etc/systemd/system/pg-tunnel-15432.timer
   systemctl daemon-reload
   systemctl enable --now pg-tunnel-15432.timer
   journalctl -u pg-tunnel-15432.service -n 25 --no-pager
   ```

   确认出现连续的 `mode=observe status=ok`。若持续 `unsafe-or-unavailable`，检查监听归属、进程标题、父 PID、`ss` 计数器和路径，不进入下一步。不要把原始连接列表或 SSH 日志复制到仓库。

2. **把 Mini 旧看门狗切为只观察。** 备份当前 14 号两个 plist 到工作树外，安装 `mac/observe-tunnel-14.sh` 到 `~/bin/` 并赋予执行权限。只对 `com.contentpipeline.db-tunnel-14-watchdog` 执行 `launchctl bootout`、替换 `~/Library/LaunchAgents/` 下同名 plist、再 `bootstrap`。确认已加载的新脚本路径，日志有 `rc=0`。它与新 SSH 客户端都使用 `-F /dev/null`、默认密钥和严格主机校验，先验证独立认证可用。
3. **再重载 Mini 14 号客户端。** 同样只对 `com.contentpipeline.db-tunnel-14` 替换 plist 后重载，复核软文件描述符上限 8192、`ServerAliveInterval=15`、`ServerAliveCountMax=4`。确认隧道已恢复，且北京和 Mini 的探测连续成功。保留原有 `tunnel-watchdog-mac.sh` 供 43 使用。
4. **最后在北京启用修复。** 确认 Mini 已没有主动重启逻辑。以 root 通过 `systemctl edit pg-tunnel-15432.service` 新增以下专用配置，执行 `systemctl daemon-reload`。下一轮确认日志为 `mode=repair status=ok`。模式切换后重新累计失败次数。

   ```ini
   [Service]
   Environment=REPAIR=1
   ```

## 回滚与巡检

先在北京 `systemctl disable --now pg-tunnel-15432.timer`，并 `systemctl stop pg-tunnel-15432.service` 停止可能在途的检查。再把专用配置改为 `Environment=REPAIR=0` 并重读配置。确认已无主动修复后，按需在 Mini 还原 14 号客户端和看门狗备份并重载。不要同时打开两端修复。

记录 `term-sent` 与后续首次 `ok` 的时间间隔。若出现 `hourly-limit`、连续 `unsafe-or-unavailable` 或未恢复，人工核对链路和本机数据库健康。不要清除限流计数，也不要按端口批量终止进程。

离线测试在仓库根目录运行。

```sh
python3 -B -m unittest discover -s 05-operations/ssh-tunnel/vps
bash 05-operations/ssh-tunnel/mac/tunnel-watchdog-mac.test.sh
```
