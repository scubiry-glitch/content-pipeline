# 会议纪要原件流转与任务清单

## 流程与查看入口

```text
归档服务器的 98wiki / 99wiki / public-affairs 来源
    │ feishu-archive.sync，每 15 分钟
    ▼
~/Archives/content-pipeline（文件镜像及指纹清单）
    │ meeting-archive-bridge，每 15 分钟，按目标工作区核对历史和增量
    ▼
98wiki → ~/feishu-workspace/Weekly/会议档案
99wiki → ~/feishu-workspace/Weekly/99wiki/会议档案
public-affairs → ~/feishu-workspace/Weekly/public-affairs/会议档案
    │ meeting-archive-watch，每 60 秒
    ▼
文件指纹去重 → 提取可读文字 → 会议上传接口
    │ 新会议提交自动解析，重复文件复用既有会议
    ▼
会议解析队列 → 实际写回 → 会议库详情
```

网页入口为会议「生成中心 → 原件流转」(`/meeting/generation-center?tab=archive`)。超级管理员可查看所选工作区来源目录的清单、监听任务是否加载、最近退出码、待处理和待重试数，以及当前工作区已关联会议的解析状态和链接。读取失败显示未知，不按零处理。

服务器同步记录仍在知识库 `/kb/runs` 的「文档归档链路」。会议总览提供该入口，展示最近转存回执；尚无成功回执时提示未接通。往知识库发布文档与导入会议是两条独立消费路径。

## 来源与本机落点

- 同步脚本为 `~/Library/Application Support/content-pipeline/feishu-archive/sync.py`，仓库版本在 `onekeydeploy/feishu-archive/sync.py`。
- 服务器为 vm46，98wiki 飞书来源根目录为 `/root/.openclaw/workspace/98wiki/feishu/`，包含 `周报与会议原始资料/` 子目录。
- 99wiki 同样参与每 15 分钟同步，来源包括 `/root/.openclaw/workspace/99wiki/feishu/`、`wechat/` 和 `projects/`，本机对应 `~/Archives/content-pipeline/99wiki/`。导入会议前仍需明确会议目录及对应工作区。
- 本机镜像为 `~/Archives/content-pipeline/98wiki/feishu/`，同步清单为 `~/Archives/content-pipeline/.state/catalog.sqlite3`。
- 会议监听目录为 `~/feishu-workspace/Weekly/会议档案`。默认工作区使用原目录，99wiki 使用独立目录和监听状态，避免串入工作区。

## 会议目录监听

| 项目 | 位置或行为 |
|---|---|
| 任务 | `com.contentpipeline.meeting-archive-watch`，每 60 秒 |
| 定义 | `~/Library/LaunchAgents/com.contentpipeline.meeting-archive-watch.plist` |
| 脚本 | `~/Library/Application Support/content-pipeline/meeting-archive-watch/watch.py` |
| 状态 | 同目录 `watch.sqlite3`，保存文件状态、指纹及会议/run 回执 |
| 接收记录 | 同目录 `watch.log` |
| 失败记录 | 同目录 `errors.log` |
| 上传入口 | `/api/v1/meeting-notes/sources/upload-task` |
| 解析队列 | `/meeting/generation-center?tab=queue` |
| 结果 | `/meeting/library`，单篇 `/meeting/<UUID>/a` |

首次初始化将已有文件登记为基线，保留已有分析。新增文件先等待文件状态稳定，再计算 SHA-256。相同指纹复用回执，上传接口返回重复会议时复用已有会议。请求结果丢失后先查询已提交任务，避免重复入队。失败指数退避，最长一小时后再试。这里的待重试文件仍属于待处理总数。

清单变动时间表示 SQLite 文件最后变动，不能当作扫描心跳。监听器目前没有每轮心跳或逐轮扫描统计，所以网页不会据此声称最近一次扫描成功。基线指纹也没有自动关联会议 ID，网页的解析统计仅覆盖已有回执关联的当前工作区会议，并不代表全部历史会议。

## 网页接口

`GET /api/v1/meeting-notes/archive/status`，仅超级管理员，禁用缓存。只读本机状态与数据库，不触发同步、上传或重跑。会议和 run 查询显式限定当前工作区。页面每分钟刷新，也可手动刷新。接口不返回日志正文、原件内容或凭证。同步卡片同时显示 vm46 原件目录、本机镜像目录，会议卡片显示独立监听目录。


## 历史补齐与增量转存

转存脚本为 `api/src/scripts/meeting-archive-bridge.ts`，安装脚本为 `onekeydeploy/meeting-archive/install-bridge.py`。安装必须在已合入 main 且 API 已加载工作区归属修复后执行。

来源是两边 feishu 镜像中的可读会议原件。按文件名中的会议、纪要、录音、逐字、转写、洽谈、座谈、交流会等标记筛选，排除图片页片段、目录、索引、提纲和独立方案讨论稿。未命中会议标记的材料继续留在文档链路。DOCX 与本机既有抽取器处理 PDF，其余文字格式直接读取。正文不足和读取失败记在私有清单，绝不当作成功导入。

先按原件 SHA-256、规范化全文指纹及来源文件名核对，再复用会议模块 `detectSameMeetings` 规则识别同场会议。已有会议及分析保持原样。多份同场原件选择规范文档，文件版本后缀在匹配时去除，实际文件名及材料版本保留。同场已有待导入原件时继续复用它。原件保留在镜像，新文件通过隐藏临时文件和原子硬链接转存，目标存在时校验指纹，人工改动的目标不会被覆盖。

转存清单在 `~/Library/Application Support/content-pipeline/meeting-archive-bridge/preview.json` 和 `last-run.json`。清单包含原件相对路径、指纹、匹配会议和处理结果，运行期文件不进入 Git。网页只读取计数及时间。

安装新增 `com.contentpipeline.meeting-archive-bridge`（900 秒）和 `com.contentpipeline.meeting-archive-watch-99wiki`（60 秒）。前者使用 OS 文件锁防止重入；后者以独立来源、工作区和 SQLite 回执上传并按 staged 入队。默认工作区沿用已有监听器。初始化 99wiki 监听状态在转存之前完成。解析依旧由现有共享 worker 容量调度。

统一任务入口为 `/kb/scheduler-runs`。T3 和 launchd 显示各自实际提供的计划及最近状态，质检显示批次最近回执，API 原有运行历史继续按工作区查询。


## 2026-12-11 启用记录（悉尼时间）

16:32 已启用转存及 99wiki 独立监听，首轮复制 98wiki 16 份、99wiki 47 份原件。其余原件保留已有会议、合并同场版本或记录正文不足。这里的复制份数不等于新文章完成数，解析的真实结果见网页队列和会议详情。

两个来源明确请求 staged，并在来源配置中设置 `workerHint=laptop-worker`。来源工作区同时传给资产创建与解析入队。首轮验证中发现系统 auto 路由覆盖来源默认值，已保存原路由/状态回执后纠正尚未执行的任务，回执在私有 `meeting-archive-bridge/routing-recovery.json`。先前已开始的任务保留执行结果。笔记本共享处理容量按已授权上限 5 篇调度。

| 工作区 | vm46 原件目录 | 本机镜像 | 会议监听目录 |
|---|---|---|---|
| default | `/root/.openclaw/workspace/98wiki/feishu/` | `~/Archives/content-pipeline/98wiki/feishu/` | `~/feishu-workspace/Weekly/会议档案` |
| 99wiki | `/root/.openclaw/workspace/99wiki/feishu/` | `~/Archives/content-pipeline/99wiki/feishu/` | `~/feishu-workspace/Weekly/99wiki/会议档案` |

解析运行核对中，笔记本当前通道为智谱直连，遇到真实 HTTP 429。Bella 网关直连探测连接超时，本机既有 Bella 隧道的聊天端点返回 404。部分已提交解析处于失败状态，具体数量以会议总览实时状态为准。失败记录与路由恢复回执均保留，后续重试需先恢复可用通道。模型切换仍以 Bella 真实 429/529 回执为依据。

## 公共事务线来源接入

初始化或核验其他工作区时，使用项目 [workspace-archive-setup skill](../skills/workspace-archive-setup/SKILL.md)，包含只读预检和分阶段验收步骤。

用户指定使用 43（`43.156.49.59`）的独立 `public-affairs` 目录。2026-12-11 悉尼 19:17 已在用户批准后合入本机 main 并启用三个通道及独立会议监听。现有工作区的数据不搬入这里。

| 用途 | 43 原件目录 | 本机镜像 |
|---|---|---|
| 飞书材料及会议原件 | `/root/.openclaw/workspace/public-affairs/feishu/` | `~/Archives/content-pipeline/public-affairs/feishu/` |
| 微信材料 | `/root/.openclaw/workspace/public-affairs/wechat/` | `~/Archives/content-pipeline/public-affairs/wechat/` |
| 项目材料 | `/root/.openclaw/workspace/public-affairs/projects/` | `~/Archives/content-pipeline/public-affairs/projects/` |

- 原件同步复用 `com.contentpipeline.feishu-archive.sync`，每 15 分钟经 SSH、rsync 拉取并校验 SHA-256；三个通道只映射到公共事务线。这里接收已经放在服务器目录中的文件，尚不包含飞书机器人聊天到目录的上游分流配置。
- 知识库复用本机抽取、每 30 分钟发布，以及每日 03:00 悉尼时间的文档分析。每次分析上限、抽取间隔沿用全局设置，不新建一套重复任务。原件 SHA 相同就复用抽取结果，并记录独立来源路径；发布按目标工作区的文件和正文指纹去重。会议重复的自动暂缓也只核对该来源的目标工作区。
- 会议原件仍从 `feishu/` 筛选，经过共享的 15 分钟转存进入 `~/feishu-workspace/Weekly/public-affairs/会议档案/`。独立监听 `com.contentpipeline.meeting-archive-watch-public-affairs` 每 60 秒扫描，状态在 `~/Library/Application Support/content-pipeline/meeting-archive-watch-public-affairs/`。请求明确带本工作区、专用上传来源，采用 staged / laptop-worker，复用共享的 5 篇处理容量。
- 新来源初始化不把已有文件标成已归档基线；文件存在时会实际核对并处理。没有原件时是空目录，不表示生成失败。转存回执必须包含本来源的实际扫描记录，不能借用其他来源的回执显示已接通。

安装命令（合入本机 main 后执行，工作区 UUID 从实际数据库读取）：

```bash
python3 onekeydeploy/meeting-archive/install-public-affairs.py --workspace <公共事务线工作区UUID> --check
python3 onekeydeploy/meeting-archive/install-public-affairs.py --workspace <公共事务线工作区UUID>
```

安装器通过版本号保护保存全局来源映射，保留其他工作区设置，并在私有 `public-affairs-setup/` 保存修改前快照。已有监听回执复用，重复安装不清空清单。安装不修改现有定时任务的周期。

查看时先切换到公共事务线：会议原件流转 `/meeting/generation-center?tab=archive`，会议结果 `/meeting/library`；知识库链路 `/kb/runs`，文档 `/kb/documents`；所有已安装任务和最近回执在 `/kb/scheduler-runs`。知识库运行页的原始记录计数按首次抽取来源统计；复用其他来源抽取结果时，单看该计数不代表本工作区发布数量，应同时看发布回执。

19:27 首轮真实文件核验：feishu 镜像有 2 个普通文件，其中 1 个为索引；1 份会议正文抽取成功、转存并分析写回。知识库按同工作区已有会议暂缓 1 份，未重复创建文档。启用中补齐原始缓存来源 CHECK（迁移 036），保留原有 1,997 行及其他约束；各任务恢复后退出码为 0。逐项回执在私有 `public-affairs-setup/activation-verification.json`。

## 工作区会议解析推送

工作区设置新增「会议解析推送」，由该区 owner/admin 配置飞书群机器人、通知名称及详情站点。地址保存到专用配置表，读取接口只返回是否已配置，不回显 webhook。通知发送会议标题、工作区名称、有限的一句话结论／SCQA／张力摘要和查看按钮，不发送完整正文。

- 配置接口为 `/api/v1/meeting-notes/workspaces/<workspaceId>/push`（GET/PUT）；真实发送测试为同路径 `/test`，带一次性 `requestId`，可指定本区已完成会议。所有路径按目标工作区校验成员角色。
- API 后台任务 `workspace-meeting-push` 每 10 秒扫描已启用来源。只自动推送启用后新入库、且会议级全轴 run 已成功的会议；启用前的历史会议即使补跑成功也不自动推送。指定旧会议可单独去重补发，保留发送回执。笔记本 worker 完成写回同样能被识别；worker 进程不启动第二套推送任务。
- 同一成功 run 自动通知按工作区与去重键只入队一次；上传回调已使用相同地址时跳过工作区自动通知。发送前核对配置版本、会议归属和成功状态，经 kernel 外发门禁审计，secret 未经单条确认会拦截。
- 发送领取先提交，随后调用飞书；HTTP 成功且飞书业务码为 0 才记成功。超时及进程中断可能已发送，记为「送达状态待确认」并不自动重发，避免刷屏。失败和未知状态在工作区设置里可查。
- 按用户要求，通知按钮链接为 `/meeting/shared/<token>/detail/a`，持有链接可免登录只读查看本场会议。复用该会议有效的 link 分享，不复用 targeted 或已过期链接，也不延长已有链接期限；没有有效分享时，在本次卡片通过外发门禁后创建七天 link 分享，并与发送领取一并提交。门禁拒绝时不创建分享链接，不改变工作区全员共享开关。原 `/meeting/open/<meetingId>?workspaceId=<workspaceId>` 成员入口继续供其他成员链接使用。

数据表为 `mn_workspace_push_settings`、`mn_workspace_push_deliveries`，迁移 052 在启动账本中；两表均含 NOT NULL 工作区与强制 RLS。原件、webhook 和运行回执只存私有环境，不进入 Git。

结构化纪要中的“会议时间、会议性质、记录来源”和业务小节属于文档字段。解析时按格式区分字段与发言者，保留已声明名册及带时间码的发言归属，并保持原有段落和证据轮次。原始 ASR 的编号只是录音标签；姓名绑定需本场证据或人工确认，有依据的业务角色与已实名人物分开记录。人工确认不把转写误字学习成跨会议别名。

## 参会人校对与回放

Stage 3 的人员提示词按原文区分参会、发言、任务提及和反证。Stage 5 通过 attendance.ts 独立读取名单与介绍，把逐候选结果放在 analysis.attendanceReceipts。来源版本在 analysis.attendanceSourceHash。质检按原文反查漏项、未定位的长发言、设备标签和单账号对话。候选未被采纳时可按 reason 查到具体原因。

每日会议整理刷新同场映射后执行 repairAttendance。每工作区每轮最多 50 份有版本差异的 staged 档案。MN_ATTENDANCE_WORKER=0 可以关闭这一环节。脚本直接调用默认只读，第三个参数为 true 才写回。校对结果见 metadata.attendanceReview。版本包含原文、分析、现有名单、人工覆盖、确认和驳回、同行映射材料与规则版本。只允许同工作区 duplicate、contained、same_recording 关系共享具名名单和介绍。人工分析不进入自动修复。需移除旧条目或存在别名冲突时保留原名单并标记 check_references，复核分歧、观点和行动项。空名单应先看原文是否提供出席信息。

本地批次通过 batchAttendance 调用同一规则。回放从批次运行目录执行 node quality-attendance-replay.cjs，使用只读事务、原文哈希和修复前快照，回放结果只存本地。该脚本依赖批次自身的配置及快照。仓库内使用合成样本，运行 npx vitest run tests/unit/meeting-notes/attendance.test.ts。修改采纳条件时同时复查没有引入账号重复、缺席者和行动项收件人，抽查新增称谓，避免把新增候选数当作识别正确率。

## 工作区花名册每日盘点

会议每日整理默认在悉尼时间 04:00 启动。同场映射刷新成功后，只有非共享工作区的 `workspaces.settings.meetingRosterAuto` 为布尔值 `true` 时才执行盘点。该键缺省或设为 `false` 时跳过，已确认的记录保留。出席名单校对仍由 `MN_ATTENDANCE_WORKER` 单独控制。

- 只看当前工作区可见的 staged 会议，跳过人工覆盖和正在分析的会议。相同原稿、录音时间戳和同场映射合并计数。两个独立场次的实名发言，或原稿开头有已确认的编号对照且同名者实际发言，才可新建中文姓名档案。
- 花名册内唯一匹配的真人姓名或既有别名可直接确认。单位、账号和同音冲突、多人共用声道以及证据不足的候选，按场次进入「会议 → 人名认领」。保留已有人工结论、驳回和忽略记录。编号声道和纯提及不作为实名发言。
- 以原文和空归属为条件，回填承诺、决策、开放问题、主张和立场。人工编辑或已撤回的记录保持原样。自动确认记录保留规则版本、原文 SHA-256 和行号，不向模型发送原文。
- 只读检查可用 `previewRoster(db, workspaceId)`。写入通过工作区事务和事务级互斥锁进行。每日回执在 `mn_hygiene_daily.result.roster`，字段 `created`、`confirmed`、`resolved`、`backfilled`、`review` 分别统计新增人物、确认参会、结案提及、回填引用和本轮待核姓名。待核按姓名去重，重跑时仍会列出尚待处理的姓名。
