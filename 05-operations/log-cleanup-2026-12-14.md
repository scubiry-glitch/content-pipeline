# 本机日志清理清单（2026-12-14）

> 状态：A、B、C 三组已按用户确认删除（2026-12-14 11:56）；D、E 未动。
> 后续：2026-12-16 重新盘点见 [log-cleanup-2026-12-16.md](log-cleanup-2026-12-16.md)。
> 依据：CLAUDE.md「先列清单再删除」、Agents.md 第 5 条（删除数据须先问用户）。
> 盘点时间：2026-12-14 11:53 CST · 磁盘：/ 已用 27G / 40G（70%），剩 12G

## 结论

- 磁盘不紧张（剩 12G），没有必须清理的项。
- 可回收的大头：journal 1.1G、btmp.1 276M、openzep 旧日志 208M、auth.log.1 86M。
- A + B + C 合计约 600 MB；D 约 800 MB。
- 运行中进程正在写的日志（E 组）不动。

## A 组 · 空文件

| 路径 | 大小 | 日期 |
|------|------|------|
| `/root/.pm2/logs/ecosystem.worker-error.log` | 0 | 2026-12-12 00:21 |
| `/root/.pm2/logs/ecosystem.worker-out.log` | 0 | 2026-12-12 00:21 |

## B 组 · 已轮转的历史日志

| 路径 | 大小 | 日期 | 说明 |
|------|------|------|------|
| `/var/log/btmp.1` | 276M | 12-01 | SSH 失败登录记录（已轮转） |
| `/var/log/auth.log.1` | 86M | 12-13 | |
| `/var/log/auth.log.2.gz` – `auth.log.4.gz` | 约 23M | 11-22 至 12-06 | |
| `/var/log/syslog.1`、`syslog.2.gz` – `syslog.4.gz` | 约 3.3M | 11-22 至 12-13 | |
| `/var/log/nginx/access.log.2.gz` – `access.log.14.gz`（12 个） | 约 250K | 11-30 至 12-12 | |
| `/var/log/nginx/error.log.1`、`error.log.2.gz`、`error.log.3.gz` | 不到 1K | 05-14 至 12-05 | |

合计约 390M。均为 logrotate 已轮转或压缩的副本，删除不影响运行中的服务。

## C 组 · 进程已不运行的旧服务日志

| 路径 | 大小 |
|------|------|
| `/var/log/openzep/openzep.log-20260422-1776787209` | 104M |
| `/var/log/openzep/openzep.err.log-20260422-1776787209` | 99M |
| `/var/log/openzep/openzep.out.log-20260422-1776787209` | 5.3M |

盘点时没有 openzep 进程在运行。同目录下 0 字节的 `openzep.log`、`openzep.err.log`、`openzep.out.log` 保留不动。

## D 组 · systemd journal

- `journalctl --disk-usage`：Archived and active journals take up 1.1G。
- 覆盖范围：2026-11-26 07:23 至今（只有一次启动）。
- 建议命令：`journalctl --vacuum-size=300M`，预计回收约 800M，按每天约 45M 估算保留最近 5–6 天。

## E 组 · 正在写入的日志（不动）

| 路径 | 大小 | 说明 |
|------|------|------|
| `/root/worker/mn-worker.out.log` | 49M | 两个运行中的 worker 实例都在追加；每 4 小时状态汇报依赖它 |
| `/root/worker/mn-worker.err.log` | 57M | 同上；含 pm2 实例 6980 次重启期间的端口占用报错 |
| `/var/log/btmp` | 137M | 仍在增长（SSH 失败登录） |
| `/var/log/auth.log`、`syslog`、`tunnel*.log`、`tun2socks.log` | 约 40M | 活跃 |
| `/tmp/openclaw/openclaw-2026-05-06.log` | 93M | `openclaw-gateway` 进程在跑，文件今天 11:49 还在变 |

截断 `mn-worker.out.log` / `mn-worker.err.log` 会丢掉状态汇报的对比基线，需单独确认。

## 执行记录

- 2026-12-14 11:55 左右：用户确认清理 A + B + C。
- 2026-12-14 11:56：删除 30 个文件（A 2 个、B 25 个、C 3 个）。`/var/log` 2104M → 1509M，回收约 595M；`/` 占用 70% → 69%。
- 复核：nginx、content-pipeline-worker 正常；`mn-worker.out.log` / `err.log`、journal、`btmp`、openclaw 日志均未动。
- `content-pipeline-moments` 在 11:55:19 收到停止指令，早于删除操作，不是本次清理触发的。
- D、E 组：未执行。
