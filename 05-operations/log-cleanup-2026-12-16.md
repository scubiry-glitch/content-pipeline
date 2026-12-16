# 本机日志清理清单（2026-12-16）

> 状态：A、B、C、D、E 五组已按用户确认删除（2026-12-16 09:17）；F 组未动。
> 依据：CLAUDE.md「先列清单再删除」、Agents.md 第 5 条（删除数据须先问用户）。
> 盘点时间：2026-12-16 09:13 CST · 磁盘：/ 已用 31G / 40G（82%），剩 7.0G
> 上一次：见 [log-cleanup-2026-12-14.md](log-cleanup-2026-12-14.md)（A+B+C 已删，D、E 未动）

## 结论

- 磁盘从 12-14 的 69% 涨到 82%（剩 7.0G），两天多了约 5G。日志里最大的增量是 A 组：已停止的 claude-relay 服务留下 2.9G 的 stdout 日志。
- 可回收：A 约 2.9G、B 约 1.0G、C 约 0.1G、D 56M、E 约 135M，合计约 4.2G。全部清掉预计回到 71% 左右。
- 运行中进程正在写的日志（F 组）不动。
- 日志之外的占用（不在本次范围）：`/root/.npm` 4.1G、`/root/.cache` 921M、`/tmp` 747M（chromelibs 225M、malware 209M、deploy-build-* 147M）。

## A 组 · 已停止服务的日志

`claude-relay.service` 当前 `inactive` + `disabled`，没有进程占用这些文件。

| 路径 | 大小 | 最后写入 | 说明 |
|------|------|----------|------|
| `/runweb/claude-relay-service/logs/systemd-stdout.log` | 2.9G | 12-14 22:12 | 服务 stdout，覆盖 2026-05-14 17:57 至 12-14 22:12；末尾是 SIGTERM 优雅关闭 |
| `/runweb/claude-relay-service/logs/claude-relay-error-2026-12-14.log` | 5.3M | 12-14 22:11 | |
| 同目录其余 33 个文件（6–7 月、12 月的 `.gz` / `.1` / `.2`，以及 0 字节的占位日志） | 9.1M | 5-14 至 12-14 | 已轮转或压缩 |
| 同目录 4 个 `.claude-relay-*-audit.log.json` | 5.5K | — | 保留不动（不在删除范围） |

合计约 2.92G。内容是请求日志（含来源 IP、User-Agent、requestId）。删除后无法再查这 7 个月的 relay 访问记录。

## B 组 · systemd journal

- `journalctl --disk-usage`：1.3G（12-14 盘点时 1.1G）。
- 覆盖范围：2026-11-26 07:23 至今，两次启动（11-26 → 12-14 13:04，12-14 13:05 → 现在）。
- 建议命令：`journalctl --vacuum-size=300M`，预计回收约 1.0G，保留最近 4–5 天（按每天约 65M 估算）。
- 12-14 清单里的 D 组就是这一项，当时未执行。
- 每 4 小时状态汇报读的是 `/root/worker/mn-worker.*.log`，不依赖 journal。

## C 组 · 已轮转的系统日志

| 路径 | 大小 | 日期 | 说明 |
|------|------|------|------|
| `/var/log/iaas_monitor/cloud-monitor-agent-2026-12-13T00-26-05.476.log` | 20M | 12-13 | 旧实例日志；当前实例写 `cloud-monitor-agent.log` |
| `/var/log/yunshu/{daemon,updater,hids,ScriptEngine}.log.{0,1}`（8 个） | 60M | 11-08 至 12-16 | 云安全 agent 自轮转的副本，含最近 1–2 天 |
| `/var/log/tunnel-2026-12-15T*.log`（3 个） | 15M | 12-15 至 12-16 | 隧道日志按名字轮转；当前写 `tunnel.log` |
| `/var/log/nginx`、`/var/log/redis`、`/var/log/letsencrypt` 的 `.1` / `.gz`（29 个） | 3M | 9-26 至 12-15 | logrotate 已轮转 |
| `/tmp/openclaw/openclaw-2026-12-14.log` | 0.2M | 12-14 22:12 | 按日期命名的旧日志 |

合计约 98M。yunshu 是安全 agent，删掉会丢掉最近 1–2 天的 HIDS 记录；其余都是已轮转副本。

## D 组 · 临时目录里的错误转储

| 路径 | 大小 | 日期 | 说明 |
|------|------|------|------|
| `/tmp/err_since.txt` | 56M | 12-15 01:06 | `[DB][SLOW_QUERY]` 转储，14,844 条，最慢 253 秒 |

不是服务日志，是某次排查慢查询时留下的临时文件，没有进程占用。删除后这次排查的原始记录就没了。

## E 组 · T3 自身日志

| 路径 | 大小 | 日期 | 说明 |
|------|------|------|------|
| `/root/.t3/userdata/logs/server.trace.ndjson.1` – `.10`（10 个） | 99.9M | 轮转副本 | 服务端 trace，当前写 `server.trace.ndjson` |
| `/root/.t3/userdata/logs/provider/events.*.log`（27 个） | 35.4M | 12-12 至 12-15 | 旧会话的 provider 事件日志 |

合计约 135M。不含当前会话的 `events.20c210cb-….log`（9.8M，仍在写）。删掉后无法再查这些旧会话的事件记录。

## F 组 · 正在写入的日志（不动）

| 路径 | 大小 | 说明 |
|------|------|------|
| `/root/worker/mn-worker.err.log` | 59M | 09:14 还在写；每 4 小时状态汇报的对比基线 |
| `/root/worker/mn-worker.out.log` | 47M | 同上 |
| `/var/log/btmp` | 149M | SSH 失败登录记录，仍在增长（09:14 还有来自 203.212.9.221、160.187.228.39 的尝试） |
| `/var/log/auth.log` | 37M | 活跃 |
| `/var/log/assist_client/assist-client.log` | 19M | 活跃 |
| `/var/log/tun2socks.log` | 9M | 活跃 |
| `/var/log/tunnel.log` | 4M | 活跃 |
| `/var/log/iaas_monitor/cloud-monitor-agent.log` | 12M | 活跃 |
| `/var/log/yunshu/*.log`（无后缀） | 约 25M | 活跃 |

截断 `mn-worker.*.log` 或 `btmp` 需单独确认。

## 执行记录

- 2026-12-16 09:13：盘点并列出本清单，等待用户确认；未删除任何文件。
- 2026-12-16 09:15：用户确认清理 A + B + C + D + E。
- 2026-12-16 09:17：执行完成，共删除 115 个文件并清理 journal 归档。

| 组 | 删除内容 | 回收 |
|----|----------|------|
| A | 35 个文件 | 2892 MB |
| B | journal 归档，1.3G → 297.7M | 1.0G |
| C | 42 个文件 | 98 MB |
| D | 1 个文件 | 56 MB |
| E | 37 个文件 | 135 MB |

合计约 4.2G。`/` 占用 82% → 71%（31G → 27G，剩 7.0G → 12G）。

| 目录 | 清理前 | 清理后 |
|------|--------|--------|
| `/runweb/claude-relay-service/logs` | 2.9G | 20K（只剩 4 个 audit json） |
| `/var/log` | 1.7G | 572M |
| `/root/.t3/userdata/logs` | 154M | 20M |

- journal 覆盖范围变为 2026-12-12 15:42 至今；11-26 至 12-12 的记录已删。
- 复核：nginx、content-pipeline-worker（`/health` ok，pid 112409）、content-pipeline-moments 均 active；F 组 8 个活跃日志共 335M 未动，mtime 仍在更新；T3 当前会话日志正常写入。
- `claude-relay.service` 在清理前就是 inactive + disabled（12-14 22:12 关闭），不是本次清理导致。
