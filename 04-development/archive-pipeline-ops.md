# 文档归档链路：哪些任务在跑、哪个要停

> 2026-12-10 记录。背景见 [ADR-006 执行计划](../03-architecture/ADR/006-execution-plan.md) P6.1–P6.7，进度见 [006-execution-progress.md](../03-architecture/ADR/006-execution-progress.md)。

## 一张图

```
vm46 归档目录
   │ ① feishu-archive.sync            每 15 分钟   保留
   ▼   拉原件到本机、算 SHA-256、写清单
~/Archives/content-pipeline
   │ ② archive-ingest-local           每 15 分钟   保留
   ▼   本机抽取文字和元数据
archive_raw_records 表
   │ ③ archive-publish-auto           每 30 分钟   保留
   ▼   自动发布进知识库
知识库文档
   │ ④ archive-document-enrich-daily  每天 03:00   保留
   ▼   文档分析
分析结果
```

这四段对应 https://mf.renos.life/kb/runs 页面顶部的「文档归档链路」四张卡片（接口 `/api/v1/knowledge/archive/status`，仅超级管理员）。

## 四个在用的任务

| 段 | 任务名 | 频率 | 脚本 | 干什么 |
|---|---|---|---|---|
| ① | `com.contentpipeline.feishu-archive.sync` | 15 分钟 | `~/Library/Application Support/content-pipeline/feishu-archive/sync.py` | 从 vm46（`root@43.156.49.59`）拉 98wiki、99wiki 的 feishu / projects / wechat 原件到 `~/Archives/content-pipeline`，写清单 `catalog.sqlite3` |
| ② | `com.contentpipeline.archive-ingest-local` | 15 分钟 | `api/src/scripts/archive-ingest-local.ts` | 读清单，在本机抽取，写 `archive_raw_records` |
| ③ | `com.contentpipeline.archive-publish-auto` | 30 分钟 | `api/src/scripts/archive-publish-auto.ts` | 把抽取结果自动发布进知识库 |
| ④ | `archive-document-enrich-daily` | 每天 03:00（悉尼） | `archive-enrich.ts` | 给已发布文档补分析。由调度线程 9daa99ab 的计划任务触发，不是 launchd |

- 任务定义：`~/Library/LaunchAgents/com.contentpipeline.<名字>.plist`（④ 除外）。
- 安装脚本：`onekeydeploy/feishu-archive/install-mini.sh`（①）和同目录的 plist 文件（②③）。
- 状态监控的代码：`api/src/modules/content-library/sources/archive/status.ts`，加新任务要在那里的 `ARCHIVE_JOBS` 补一行。

## 要停的：`feishu-archive.publish`

- 任务定义：`~/Library/LaunchAgents/com.contentpipeline.feishu-archive.publish.plist`
- 脚本：`~/Library/Application Support/content-pipeline/feishu-archive/publish.py`（每 60 秒）
- 日志：同目录 `logs/publish.log`、`publish.err`

它是旧链路的最后一段：① `sync` 拉原件 → 笔记本 v1 抽取 → `publish` 按人工定的工作区发布。

停用原因：

- 上游已断。P6.1 把 `auto-enroll` 改名为 `auto-enroll.disabled-P6.1`，笔记本不再领任务。
- 新原件走 ②③，不经过它。
- 它只发过 3 份试点（见 `pilots.json`），日志一直是 `published 0 errors 0`。
- 它绕过新的发布口径直接写主库，留着会让「文件从哪条路进库」说不清。

停用前核对一件事：那 3 份试点如果有新的 bella 分析还没发过，先让它发完或手工补上。

```bash
# 看状态
launchctl print gui/$(id -u)/com.contentpipeline.feishu-archive.publish
# 停用（保留 plist 和代码）
launchctl bootout gui/$(id -u)/com.contentpipeline.feishu-archive.publish
# 恢复
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.contentpipeline.feishu-archive.publish.plist
```

P6.7 还要一起停 vm46 上写 124 的旧采集和分析，都属于 ADR-006 里标 🧑 的 P6.7，要用户确认后才动。停用只停任务，代码和数据都保留。

## 容易混的地方

- `feishu-archive.sync` 和 `feishu-archive.publish` 名字像，是两个任务：前者在用，后者要停。
- `feishu-archive` 是整条链路最早的名字，那时只有飞书来源。现在 `sync` 也拉 projects 和 wechat，只是任务名没改。
- `sync.log` 里每行的 `published` 字段是 `sync.py` 自己的统计数，不是入库数。

## 查看命令

```bash
launchctl list | grep contentpipeline            # 本机所有相关任务
launchctl print gui/$(id -u)/<任务名>             # 单个任务的状态和最近退出码
tail -f "$HOME/Library/Application Support/content-pipeline/feishu-archive/logs/sync.log"
```
