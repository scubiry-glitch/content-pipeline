# 初始化操作细节

## 当前实现与目录

以项目实际检出为 `REPO`、既有工作区为 `WORKSPACE`、来源名为 `DOMAIN`。这些是操作参数，不在技能中固定业务 UUID。

| 环节 | 代码或位置 |
|---|---|
| SSH + rsync + SHA 校验 | `onekeydeploy/feishu-archive/sync.py`；安装版本在 `~/Library/Application Support/content-pipeline/feishu-archive/sync.py` |
| 本机镜像、对象与清单 | `~/Archives/content-pipeline/<DOMAIN>/<channel>/`、`.state/objects/<DOMAIN>/`、`.state/catalog.sqlite3` |
| 抽取和别名路径 | `api/src/modules/content-library/sources/archive/localIngest.ts`；入口 `api/src/scripts/archive-ingest-local.ts` |
| 文档发布与工作区内去重 | `content-library/sources/archive/import.ts`、`settings.ts`；入口 `api/src/scripts/archive-publish-auto.ts` / `archive-import.ts` |
| 会议筛选与转存 | `api/src/scripts/meeting-archive-bridge.ts`、`meeting-notes/ingest/archiveBridge.ts` |
| 会议来源、目录与页面档案 | `meeting-notes/ingest/meetingNoteChannelService.ts`、`archiveProfiles.ts` |
| 启动迁移 | `api/src/db/ensureKnowledgeSchema.ts`、`content-library/migrations/` |

模块相对路径均在 `api/src/modules/` 下。现有来源为 98wiki → default、99wiki → 99wiki、public-affairs → 公共事务线的实际 slug。后者的 slug 不是 `public-affairs`。43 的目录为 `/root/.openclaw/workspace/<DOMAIN>/{feishu,wechat,projects}/`，实际 SSH 主机从当前安装脚本及用户选择核对，不从旧文档里的 vm46 名称推测。

默认工作区会议目录沿用 `~/feishu-workspace/Weekly/会议档案/`；99wiki 和 public-affairs 分别用 `Weekly/99wiki/会议档案/`、`Weekly/public-affairs/会议档案/`。其他来源须显式实现档案，不能落入 default 的目录。

## 数据库与代码前置

1. 核对真实工作区、原件表与路径表是否存在。读取 `pg_constraint` 的实际 `archive_raw_records_source_domain_check`，不能只看 TypeScript 枚举。
2. 当前迁移 `036-archive-public-affairs.sql` 扩展原始缓存的来源 CHECK，并通过 `cl/036-archive-public-affairs` 进入启动账本。增加其他 domain 要新开迁移，不修改已登记 SQL 的校验和。
3. 在本地临时表先复现旧约束拒绝新来源；执行新 SQL 两次，验证旧来源及其他约束保留、新来源可写、未知来源仍被拒绝。实际迁移前存约束和行数快照，使用有限的 lock timeout；执行后核对行数、其他约束及账本。
4. 新 domain 还须扩展同步域/通道、抽取 `ROOTS`、归档设置 schema 和发布目标、会议目录档案及桥接映射。不要把未支持的工作区路由到已有来源。

原始缓存按文件 SHA 全局复用；目标资产按工作区隔离。新来源里确实存在同一文件时，记录 `archive_raw_record_paths` 别名，再用该别名证明来源归属，不能把全库旧资料批量导入新工作区。自动会议暂缓按当前来源的目标工作区判断；保留人工暂缓配置。

## 公共事务线现成安装

以下安装器检查工作区名称，复用既有的、支持显式 workspace 的 99wiki 监听模板；不是通用新租户安装器。代码和迁移先完成，再在获准的本机 main 执行：

```bash
python3 onekeydeploy/meeting-archive/install-public-affairs.py \
  --workspace <数据库中公共事务线UUID> --check
python3 onekeydeploy/meeting-archive/install-public-affairs.py \
  --workspace <数据库中公共事务线UUID>
```

`--check` 只检查安装环境；实际写配置前另有数据库约束检查。安装用工作区行锁和全局设置 revision，保留其他设置；新来源使用 staged / laptop-worker。修改前及安装回执在私有 `~/Library/Application Support/content-pipeline/public-affairs-setup/`，不提交 Git。

新监听用空回执起步，不将历史文件直接标成成功。重复安装复用已有 SQLite。其他工作区的新安装应采用相同约束，但必须配置自己的目录、来源和状态，不能复制旧来源 ID 或旧 SQLite。

## 共享任务与首轮运行

| 任务 | 当前周期 / 行为 |
|---|---|
| `com.contentpipeline.feishu-archive.sync` | 每 900 秒；SSH 清单、rsync、SHA 校验后发布镜像 |
| `com.contentpipeline.archive-ingest-local` | 每 900 秒唤醒；实际间隔看全局设置，当前默认 30 分钟 |
| `com.contentpipeline.meeting-archive-bridge` | 每 900 秒；只从 feishu 镜像筛可读会议 |
| `com.contentpipeline.meeting-archive-watch[-DOMAIN]` | 每 60 秒；独立 workspace/source/SQLite；default 没有后缀 |
| `com.contentpipeline.archive-publish-auto` | 每 1800 秒；按设置和工作区去重发布 |
| T3 `archive-document-enrich-daily` | 当前悉尼时间每天 03:00；份数、开关看设置 |

复用已安装任务，不为新工作区重复建每日分析或共享任务。不改其他任务周期、旧批次范围或模型策略；worker 并发以本会话已批准值为准，公共事务线启用时共享容量为 5。

先执行所选来源的同步并留存元数据回执：

```bash
python3 "$HOME/Library/Application Support/content-pipeline/feishu-archive/sync.py" \
  --domain public-affairs
python3 "$HOME/Library/Application Support/content-pipeline/meeting-archive-bridge/run.py"
```

桥接使用现有 OS 锁包装器；它按所有已配置来源幂等核对，不绕过锁另起一轮。同步会把 feishu 索引等普通文件也计入镜像；抽取和会议筛选会排除 INDEX/README 等辅助文件，所以镜像数不等于可读文档数。

有真实新原件时，按本次 SHA 限定抽取，避免把无关积压算进首轮；下列 Node 命令从 `api/` 执行：

```bash
node --no-warnings --env-file=.env --import tsx src/scripts/archive-ingest-local.ts \
  --apply --sha <本轮实际SHA256>
node --no-warnings --env-file=.env --import tsx src/scripts/archive-import.ts \
  --source public-affairs --apply
```

没有真实原件时只报告空目录与预检结果，不向业务库塞入虚构会议。抽取已知 SHA 应复用，重复上传应复用原会议。若会议已先进入同工作区，知识库 `held` 增加是正常去重；状态页的 `unpublished` 仍可能包含自动暂缓项。不要为清零计数关掉去重。

## 验收与恢复

- 先检查工作区 `is_shared` 及用户预期。它的含义是全员可读，包括非成员，不是“仅本人跨区可见”。预检默认将开启共享视为待处理，用户已明确授权全员共享时才加 `--allow-shared`；不要静默改变用户既有权限选择。
- 比较修改前后 settings：只能增加本来源映射及其工作区配置，旧暂缓、密级、分析开关等保持原值。确认专用来源属于准确的 workspace，且请求显式传 workspace/source。
- `launchctl list <label>` 已加载与最近退出码分开判断。修复后通过原任务重跑；手动 CLI 成功不会刷新 launchd 的旧失败码。不要仅因进程在就判定成功。
- 调用实际接口：`GET /api/v1/meeting-notes/archive/status`、`/api/v1/knowledge/archive/status`、`/api/v1/knowledge/scheduler/overview`。会议状态需要已选工作区的会话；全局 API key 不具备这个工作区上下文。若用临时核验会话，仅用现有管理员，token 留在内存，用后撤销，不改用户原会话。
- 用同一成员的独立短期会话验证当前工作区及其他工作区：会议库列表和真实 `GET /api/v1/meeting-notes/meetings/<id>/detail?view=A|B|C` 应按所选工作区隔离。不要用未注册的 `/meetings/<id>` 得到的 404 当作通过。此回归仅覆盖这些入口，不代表租户隔离线 T1–T5 已完成。
- 核对页面真正使用的服务。API 端口读实际环境，静态构建服务和 5173 开发服务分别检查；本项目 Cloudflare 静态入口见 `deploy/cf-tunnel/static-server.cjs`，不把开发页当作生产构建回执。
- 会议转存回执必须包含本来源 key；其他来源成功不能代表本来源扫描过。监听清单 mtime 不是扫描心跳。空目录只能验证目录链路，真实文件还要查抽取、上传和 run。
- 对真实文件分别报告“已镜像、已抽取、已转存、已入队、运行中、实际写回”；请求模型不当作实际模型，最终使用看 run 回执。不得宣称一次排队已验证内容质量。
- 保留原件、历史分析、人工绑定及来源别名。遇版本或映射并发变更先重新核对。失败先按已完成状态续跑；不要清空监听数据库、重复入队或删除资产来恢复。

用户入口：先选目标工作区，再看会议 `/meeting/generation-center?tab=archive`、`/meeting/library`；知识库 `/kb/runs`、`/kb/documents`；统一任务 `/kb/scheduler-runs`。更新 `04-development/meeting-archive-pipeline-ops.md` 和 ADR 进度，实际数量及原件信息仅留私有回执。
