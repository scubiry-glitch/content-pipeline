# 时光小笺

## 调度位置

`source-moments` 注册在 [jobs/registry.ts](../src/jobs/registry.ts)。在笔记本上，它与会议队列和远程信息图共用主进程，自己处理定时、重试与关闭。启动时立即检查一次，之后默认每 15 分钟检查一次，每个工作区每轮最多读取 8 份新增或有变动的材料。火山北京使用独立进程，每轮最多检查 64 份有引用依据的公开文档。两端以工作区事务锁互斥选取材料，按来源版本去重，配图另按工作区和主题领取。

| 主 worker 的环境配置 | 用途 |
| --- | --- |
| `MN_WORKER_ONLY=true`、`WORKER_ID=laptop-worker` | 限制到主 worker，启动时另核验实际路由身份 |
| `MOMENTS_ENABLED=true` | 只在目标笔记本开启，默认关闭 |
| `MOMENTS_WORKER_HOST` | 填写该笔记本已核对的 Node 主机名。使用固定值，不能用每次启动动态读取的主机名 |
| `MOMENTS_INTERVAL_MINUTES` | 1 到 1440 的整数，默认 15 |
| `MN_WORKER_SKIP_BOOT_DDL=true` | worker 启动只检查连接，跳过迁移、索引、账号初始化和分类种子。API 行为不受影响 |
| `MOMENTS_ART_CONFIRMED_BY` | 实际确认画意的人员标识 |
| `MOMENTS_ART_APPROVAL` | 人工核对后固定的画意目录 SHA-256。禁止在启动时自动赋值 |

按目标机器现有方式配置 Bella 凭据，支持 `BELLA_API_KEY`、`BELLA_AUTH_TOKEN` 与已确认指向官方 Bella HTTPS 网关的 Claude 设置。密钥不写入代码、日志或版本库。暂停小笺可关闭 `MOMENTS_ENABLED`，只暂停配画可移除画意确认。重启前确认主进程身份和队列空闲。并发文件最小值为 1，写入 0 无法暂停。

[迁移 037](../src/modules/content-library/migrations/037-moments.sql) 由 API 的知识库迁移清单管理。若数据库中尚无对应表，任务只读取表是否存在，记录「等待时刻表就绪」。后续检查会自动恢复。该状态不会发送图片请求。

## 火山北京独立进程

从 api 目录执行 `pnpm run worker:moments`，或运行同一入口打包的 `moment-worker.cjs`。独立服务为 `content-pipeline-moments.service`，不启动 HTTP、会议引擎、其他队列或数据库迁移。禁用或重启它不影响原有会议 worker。使用固定主机名、`WORKER_ID=volcano-beijing`、`MOMENTS_ENABLED=true`，本次配置 `MOMENTS_INTERVAL_MINUTES=5`。生产部署只用 `MOMENTS_DATABASE_URL_FILE` 指向当前用户所有、权限 0600 的绝对路径普通文件。文件中为经已有隧道访问数据库的回环 URL，勿打印或写入版本库。无连接配置时仅待机，配置后需重启。

### 写作授权

- [写作模板](../src/modules/content-library/moments/prompts.ts)按类型区分。微光时刻写细节，人生来信写给日后重读的人，念念不忘保留追问，高光时刻记下具体行动。只更换标题与配文，原话和出处保持不变。
- 火山进程不读取会议转写。它只从公开文档的已核验片段中选取候选，另可领取笔记本已选出的公开会议摘句。领取前核对工作区、来源版本、可见性、公开密级和原文命中。内部和机密会议只走本地规则，未标为公开的文档不进入此任务。
- 公开摘句先在进程内脱敏。只放行受限词表覆盖的句子或可确认的通用词组，跳过敏感模式和信息不足的摘句。只把脱敏结果与文体要求交给隔离目录中的 Claude CLI，禁用工具、会话持久化及非必要流量。经 Bella 调用 `glm-5.3-flash`，核实返回的模型和 JSON 格式。模型无权读取材料、人员和来源信息。
- `MOMENTS_CLAUDE_BIN` 指向 Claude CLI。设置 `MOMENTS_WRITING_CONFIRMED_BY` 和经人工审阅后固定的 `MOMENTS_WRITING_APPROVAL`，与配画分开确认。禁用写作可移除写作授权并重启。核对摘要的命令如下，禁止用运行时计算值自动批准。

```sh
pnpm exec tsx -e "import { momentWritingDigest } from './src/modules/content-library/moments/writing.ts'; console.log(momentWritingDigest)"
```

[迁移 038](../src/modules/content-library/migrations/038-moment-writing.sql) 在小笺表增加写作状态，兼容原笔记本版本。按来源和已批准的写作版本领取，每轮每个工作区最多处理八张。先提交租约与外发审计，再请求模型。写回前复核权限、来源版本和租约。失败时仍显示规则文案，15、30 分钟后可重试，总计最多三次。诊断时仅统计当前工作区的状态和尝试次数，勿记录摘句或模型响应。

## 摘录与归属

- 一张卡归属于一个工作区内的一份材料。会议使用有转写依据的发言和轮次。知识库文档限当前可见、公开、已引用且原文与版本吻合的证据点。
- 先按规则选取原话并生成短笺。公开材料可以按下文的授权范围由 GLM 改写配文。每个来源保留一张，没找到合适的原句就记为已检查，不展示空卡。内容、权限、锚点材料或分析版本变化后重新检查。隐藏、归档或撤下的材料会在重新读取时失效。
- `GET /api/v1/moments` 返回当前工作区最近的卡片。`sourceType` 与 `sourceId` 成对传入时只读该来源。`GET /api/v1/moments/:id/image` 通过当前卡片权限读取配画，两个接口均要求登录并返回 ViewMeta。

## Bella 配画

[四种固定画意](../src/modules/content-library/moments/art.ts) 与私有内容分离。工作区首次有卡片时，按固定顺序为四种主题各准备一幅图。同一工作区的同类卡复用主题配画。出图接口仅收到固定画意与渲染选项。出图模型为 `doubao-seedream-5.0-pro-gen`，目的地为 `https://bella-openapi.ke.com/v1/images/generations`，无备用模型。

人工审阅具体画意、模型与目的地后，可在 api 目录核对当前摘要，单独记录确认人和批准的版本。

```sh
pnpm exec tsx -e "import { momentArtDigest } from './src/modules/content-library/moments/art.ts'; console.log(momentArtDigest)"
```

其他任务可通过 `modules/content-library/index.ts` 的 `bellaArtwork` 注册自己的固定公开画意。每个任务的批准范围绑定任务名、模型、目的地、指令与全部场景。变更后旧批准自动失效。动态材料仍应走相应外发门禁，不能作为公开模板拼接。

每次出图先在工作区事务内领取并经内核外发门禁记账，事务提交后再请求网关。图片通过格式和体积校验后另开事务写入。失败不影响已生成的文字卡，15、30、60 分钟后分别可重试，总计最多四次。通过 `cl_moment_art` 的 `attempts`、`next_attempt_at` 和图片是否为空检查进度。查询需显式限定工作区，勿读取图片字节或材料正文用于诊断。

## 工作区与全部信笺

调度器每轮重新枚举工作区，已有工作区和新建工作区均默认纳入。一个工作区处理失败不影响其余工作区。工作区没有符合条件的材料时不生成占位记录或请求配画。不可借用其他工作区的真实配图。

整合工作台的常驻入口为 `/home-preview/moments`。带会话调用 `GET /api/v1/moments?view=archive` 每页最多读取 24 张，可选 `kind` 和上次返回的 `nextCursor` 作为 `cursor`。游标仅用于原工作区和原文体，且不授予访问权限。每次读取列表和图片时都重新核实来源。配画未就绪或图片接口不可用时由前端显示随版本附带的固定插画。

## 统一调度和故障处理

迁移 039 注册三个按工作区隔离的表。dispatch_workers 的同一节点同一工作区只接受一个实例，30 秒续期，超过 90 秒失效。dispatch_tasks 按任务和工作区发放 120 秒租约，运行中续期。原有信笺版本、写作租约、图片缓存和外发门禁继续生效。数据库不可用时等待，审批不会自动转移。现有会议诊断接口 /runs/_diagnostics 的 dispatch 字段提供当前工作区在线状态、空余位置、任务回执和公开分析积压。

- 单场会议默认进入 laptop-worker，明确指定 local-mac 可在本机处理。其他机器不能作为单场会议的手动目标。笔记本不可用时保留队列，原有任务超时规则仍适用。每天整理时由主机提交名单核查请求，笔记本空闲时领取。旧批次独立质检工具仍由原计划管理。
- 信笺和会议使用同一个笔记本进程的并发上限。会议摘句只能留在笔记本。公开文档选材、公开摘句改写和固定配图优先 volcano-beijing，离线、忙碌或无对应能力时，具备该能力的笔记本可领取。每次领取前检查能力，写作与配画继续各自校验授权。没有授权的节点只做本地处理。
- archive-enrich 的 scheduled + apply 模式将已发布、可见、公开、非会议且原件版本相符的文档加入 dispatch_enrichment。独立分析要求 PUBLIC_ENRICH_APPROVAL 匹配 publicDispatch.ts 导出的 publicEnrichmentDigest，并且 PUBLIC_ENRICH_CONFIRMED_BY 已由授权人设置。该审批覆盖公开标题及正文前 12000 字，不能用公开摘句的审批代替。未审批的文档停在待处理状态。每次尝试均先提交外发审计，最多三次。其他原件不进入此云端队列。历史手工分析命令独立于自动调度。
- 在 api 目录使用 node deploy/build-moment-worker.cjs /绝对目录/moment-worker.cjs 构建独立包，保留服务器现有 pg 依赖和服务配置。重启后旧实例的有效心跳最多保留 90 秒，再由新实例接管。核对工作区数量、worker、features、heartbeat 及 outcome。outcome 为 ok 表示扫描执行成功，空扫描也可成功。

迁移按 API 清单执行。需要回退服务时恢复原程序包，保留数据表和任务回执。
