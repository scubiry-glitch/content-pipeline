# 无数据库的远端计算

本次切换只改变 Worker 与 Mini 的通信路径。Mini 保留唯一写库入口、调度、工单租约、模型并发锁、外发审核和结果复核。北京和笔记本运行 Node 22 独立包。Mini 故障时，新任务仍须等待 Mini 恢复。[主机容灾](../../03-architecture/ADR/006-service-disaster-recovery.md)另行实施。

|节点|职责|限制|
|---|---|---|
|Mini 上的 `local-mac`|原有本地会议、CEO、审读、文档、公开文档分析和摘句|按原调度规则参与|
|Mini 代表 `volcano-beijing`|公开文档分析、信笺配图、信息图和明确指派的单篇 staged 会议|总容量 3。未指定、自动路由和跨会议上下文不得发往北京。兼容旧指派 `cloud-worker-14`|
|Mini 代表 `laptop-worker`|已授权的 staged 会议及原有 20261208-laptop 专项|总容量 5。历史质检在队列空闲时每次占用一个槽。暂停文件为该节点状态目录中的 `pause-quality`|
|北京配文收件箱|沿用独立的投递和回执|不向它开放数据库|
|vm46|既有公开任务|不发放会议通道密钥或账号池密钥|

## 传输和失败处理

- Mini 和笔记本各自向北京发起短 SSH 请求，沿用原有已核验的主机密钥，不新增端口。禁用端口转发和 SSH 连接复用。每轮结束后才开始下个周期，空闲 8 秒、在途 2 秒，失败退避最多 16 秒。单个 SSH 子进程上限 35 秒。北京本机执行器直接读取自己的收件箱。
- 两个节点各用独立的 32 字节通道密钥。AES-256-GCM 绑定节点、方向、消息 ID 和期限。笔记本密钥只在 Mini 和笔记本持有，北京中转其密文。账号池主密钥与通道密钥分开。不要把密钥、环境文件、正文、完整载荷或回执带入仓库、命令行或日志。
- 远端每轮上报有效期 45 秒的能力心跳。Mini 仅在收到有效心跳时续工作区注册。注册 90 秒后自然失效。遇到断网，先区分传输、计算端、协调器和本地数据库。不要以 SSH 进程存活判断可以接单。
- 中继按请求 ID 原子投递，执行器先独占登记，再运行模型。已有回执直接重传，已开始但结果不明的同一请求不重新计算。Mini 只拉取和确认自己待收的回执。过期、篡改或失去归属的回执不采纳。协议临时文件在约一小时后清理。进程崩溃可能留下结果不明的业务运行，跨不同请求 ID 无法保证绝对只执行一次。恢复前先查工单、模型审计、既有结果和当前所有者。
- 同一 Bella 账号跨节点、跨工作区共用两个槽，账号繁忙时保留原有账号的备用槽。常规会议仅走原已批模型。历史批次仅在真实 429 或 529 时沿用原降级策略。未授权的会议和文档不因节点在线而获得外发许可。

## 部署与切换

1. 在工作树外建权限 700 的私有目录。安装依赖后，在仓库根执行 `bash 05-operations/compute-exchange/build.sh "$absolute_output_dir"`。构建会检查依赖树，拒绝打入数据库模块。核对目标机器收到的文件 SHA256。检查两端时钟。只给北京部署 `relay.cjs`，位置为 `/runweb/content-pipeline/compute-exchange`。
2. 把 `worker.cjs`、`claude-cli-wrapper.sh`、独立的 `channel.key` 放到相应节点专用目录。包装器权限 700，密钥和配置 600。使用现有安全通道分发密钥。笔记本经北京转交时只传一次性公钥封装的密文。明确设置 `WORKER_EXCHANGE_TARGET` 和 `EXCHANGE_KINDS`，笔记本只允许 `meeting`，北京允许 `enrich,art,infographic,meeting`。会议需要原有 `MN_BELLA_KEY_FILE`、`MN_BELLA_CLAUDE_WRAPPER` 和正确的 Claude CLI 路径。历史批次需与协调器的 `MN_ARCHIVE_BATCH_ID` 一致。远端禁止注入 PG 环境或全量 API 配置。
3. 在各自真实服务环境执行 `node worker.cjs --check`。北京使用本目录的 systemd 服务，笔记本用 launchd 加载 `com.contentpipeline.compute-worker`。确认 `status.json` 时间持续更新且能力正确。切换前在 Mini 指定 `EXCHANGE_STATE`、目标及能力，执行 `node probe.cjs`。随机串原样往返，不调模型，不重跑用户任务。
4. Mini 用独立的 API 发布副本、现有依赖和运行数据目录。笔记本协调器同时需要仓库中同层的 `scripts/quality-review-runner/{package.json,mini.ts,runner.ts,lib.ts,staged.ts}`。在私有根目录准备仅限本机连接的 `db.env`、节点子目录内的 `mini.env` 和 `channel.key`，以及仅适用于北京的既有公开文档及配图审批 `approved.env`。不要照搬远端环境。Mini 进程的 `WORKER_ID=local-mac`、`MN_WORKER_ONLY=true`，目标通过 `WORKER_EXCHANGE_TARGET` 独立传入。按计划限制并发，复用原模型审批、账号池和批次配置，仅笔记本启用 `EXCHANGE_ARCHIVE_QUALITY=true`。
5. 从 API 目录使用与正式启动一致的环境文件执行 `node --import tsx src/scripts/compute-coordinator.ts --check`。生成启动项可用 `python3 mini-agent.py coordinator "$target" "$root" "$api" "$node"`，观察进程将第一项参数换为 `observe`。先以 `pause-quality` 暂停历史质检，分批验证纯计算和协调器。核对在途任务、CLI、租约和人工暂停标记，空闲时停旧消费者，确认同名实例自然接管全部工作区。复核现场版本与配置并保留备份。
6. 质检切换前核对旧审读和修复两张表、原工作区及原批次，确认没有正在领取或运行的工单。停旧质检后移走暂停文件，核对一次实际空闲扫描。有原批次降级记录时须保留原降级状态。旧质检不得与新入口并行。历史终态失败不因迁移重新投递。
7. 只有笔记本和北京都没有客户、定时作业或自启动项依赖 15432，才按[隧道手册](../ssh-tunnel/pg-tunnel-15432.md)先停专用北京定时器，再退出 Mini 上的观察脚本和反向转发。检查没有 15432 监听，保留其他隧道。

## 观察与回退

每个节点的 `observe-start` 固定起点，观察进程按分钟向 `observations.jsonl` 追加 72 小时的本地汇总。核对注册工作区数、能力、心跳年龄、传输错误、历史质检错误，以及 `running`、`overdue` 和 `stale`。连续缺样也应排查。重启不会重置计时。侧重异常期间的后续成功、重复费用与丢失结果。仅有探针成功或空闲样本时，真实业务写回仍待验收。

回退单个节点时，先停止新领取，等在途清空并复核审计。停用相应 Mini 协调器和远端计算服务，避免同名实例交叉运行。若要退到旧版直连方式，先按隧道手册恢复 Mini 和北京 15432 并验证 PostgreSQL 握手。笔记本还须恢复本机转发，再校验实际只读查询。仅在原端口和配置已确认后恢复原 Worker 和质检 runner。继续保留回滚版本和启动配置。不要解除人工暂停或批量重置任务。

### 本轮切换保留项

- Mini 上的 `com.contentpipeline.db-tunnel-14` 和 `com.contentpipeline.db-tunnel-14-watchdog` 已持久禁用。回退需要先 enable 对应标签，再按单个 plist 执行 bootstrap。北京专用恢复定时器只在恢复旧通道并复核配置后启用。不要改动独立的 `com.contentpipeline.db-tunnel-14-moments`、不带 14 的旧启动项或全局 sshd。
- 笔记本新服务用 `caffeinate -i` 保留防空闲休眠行为。旧 `com.contentpipeline.worker-22f1cab8`、`com.mn.quality-review-runner` 和 `com.contentpipeline.worker-tunnel` 已禁用。原质检状态脚本及历史手动查询脚本仍指向笔记本 15432，日常查询改在 Mini 执行。若确需回滚质检，先暂停 Mini 质检、确认租约已释放、恢复隧道、移走旧 STOP 文件，再启用并单独加载 `~/worker/quality-review-runner/com.mn.quality-review-runner.plist`。
- 北京的 `content-pipeline-worker.service` 已禁用。只在旧数据库路径与凭证、审批配置已复核且新协调器不再领任务后恢复。切换和回滚都要考虑 90 秒注册租期以及下一次 30 秒轮询，避免手工抢占。

## Worker 版本核对

从干净的本机 main 构建。在仓库根目录执行下列命令。输出路径须在仓库外，计算包输出目录需预先建立，快照目录必须尚不存在。

```sh
bash 05-operations/compute-exchange/build.sh "$output"
bash 05-operations/compute-exchange/snapshot.sh "$snapshot"
```

构建同时生成北京与笔记本共用的计算包、北京配文收件箱、vm46 公开脚本以及中继和探针。只向各节点传输职责所需的文件，分别核对校验值并保留旧包。vm46 只传 public.cjs。协调器和观察脚本从同一份已校验的快照启动，保留各自的状态目录、原有观察起点和权限。更新观察脚本时不要重置 observe-start 或覆盖历史样本。

- 直接运行源码的 Mini 进程只在加载时检查 Git 和相关目录是否干净。独立发布目录使用 git archive 及文件摘要，启动时再次验证。运行中切换仓库分支不会刷新版本号。
- dispatch_workers.build 对本地节点保存完整提交号，对远端身份保存“协调器提交号/计算进程提交号”。加密心跳、vm46 空探针和配文常驻进程状态分别携带远端构建版本。旧版、缺失或无效版本显示 unknown。版本信息只用于诊断，不改变接单和外发权限。
- 全库巡检在读到最新一条配文 cycle 后调用 api/src/kernel/operations/workerVersionReport.ts 的 workerVersions(query, courier)。输出 workerVersions 并将其 alerts 合入巡检告警。以 Mini 本机 main 为基准。drift 表示提交不同，mixed 表示同时收到多个版本，missing 表示缺少新鲜心跳，unknown 表示没有可核实的版本。提交不同可能只涉及文档或前端，需结合差异检查。严禁将仓库当前 HEAD 回填成旧进程的版本。
- 回退优先恢复上一个已核对的发布目录或程序，分别在空闲时重载。旧协议读到新版心跳可忽略附加字段，新桥接端也兼容旧 vm46 的空数组。回退期间保留版本告警，不重置数据库租约。无需重新启用 15432。
