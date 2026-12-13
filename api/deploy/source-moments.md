# 时光小笺

## 调度位置

`source-moments` 注册在 [jobs/registry.ts](../src/jobs/registry.ts)。它与会议队列和远程信息图共用一个 worker 进程，自己处理定时、重试与关闭。每次启动立即检查一次，之后默认每 15 分钟检查一次。每个工作区每轮最多读取 8 份新增或有变动的材料。任务之间不共享队列或并发设置。

| 主 worker 的环境配置 | 用途 |
| --- | --- |
| `MN_WORKER_ONLY=true`、`WORKER_ID=laptop-worker` | 限制到主 worker，启动时另核验实际路由身份 |
| `MOMENTS_ENABLED=true` | 只在目标笔记本开启，默认关闭 |
| `MOMENTS_WORKER_HOST` | 填写该笔记本已核对的 Node 主机名。使用固定值，不能用每次启动动态读取的主机名 |
| `MOMENTS_INTERVAL_MINUTES` | 1 到 1440 的整数，默认 15 |
| `MN_WORKER_SKIP_BOOT_DDL=true` | worker 启动只检查连接，跳过迁移、索引、账号初始化和分类种子。API 行为不受影响 |
| `MOMENTS_ART_CONFIRMED_BY` | 实际确认画意的人员标识 |
| `MOMENTS_ART_APPROVAL` | 人工核对后固定的画意目录 SHA-256。禁止在启动时自动赋值 |

仅主 worker 需要上述新增配置。按目标机器现有方式配置 Bella 凭据，支持 `BELLA_API_KEY`、`BELLA_AUTH_TOKEN` 与已确认指向官方 Bella HTTPS 网关的 Claude 设置。密钥不写入代码、日志或版本库。暂停小笺可关闭 `MOMENTS_ENABLED`，只暂停配画可移除画意确认。重启前确认主进程身份和队列空闲。并发文件最小值为 1，写入 0 无法暂停。

[迁移 037](../src/modules/content-library/migrations/037-moments.sql) 由 API 的知识库迁移清单管理。若数据库中尚无对应表，任务只读取表是否存在，记录「等待时刻表就绪」。后续检查会自动恢复。该状态不会发送图片请求。

## 摘录与归属

- 一张卡归属于一个工作区内的一份材料。会议使用有转写依据的发言和轮次。知识库文档限当前可见、公开、已引用且原文与版本吻合的证据点。
- 原话在本地选取，配文为规则生成的短笺。每个来源保留一张，没找到合适的原句就记为已检查，不展示空卡。内容、权限、锚点材料或分析版本变化后重新检查。隐藏、归档或撤下的材料会在重新读取时失效。
- `GET /api/v1/moments` 返回当前工作区最近的卡片。`sourceType` 与 `sourceId` 成对传入时只读该来源。`GET /api/v1/moments/:id/image` 通过当前卡片权限读取配画，两个接口均要求登录并返回 ViewMeta。

## Bella 配画

[四种固定画意](../src/modules/content-library/moments/art.ts) 与私有内容分离。工作区首次有卡片时，按固定顺序为四种主题各准备一幅图。同一工作区的同类卡复用主题配画。Bella 仅收到固定画意与渲染选项。出图模型为 `doubao-seedream-5.0-pro-gen`，目的地为 `https://bella-openapi.ke.com/v1/images/generations`，无备用模型。

人工审阅具体画意、模型与目的地后，可在 api 目录核对当前摘要，单独记录确认人和批准的版本。

```sh
pnpm exec tsx -e "import { momentArtDigest } from './src/modules/content-library/moments/art.ts'; console.log(momentArtDigest)"
```

其他任务可通过 `modules/content-library/index.ts` 的 `bellaArtwork` 注册自己的固定公开画意。每个任务的批准范围绑定任务名、模型、目的地、指令与全部场景。变更后旧批准自动失效。动态材料仍应走相应外发门禁，不能作为公开模板拼接。

每次出图先在工作区事务内领取并经内核外发门禁记账，事务提交后再请求网关。图片通过格式和体积校验后另开事务写入。失败不影响已生成的文字卡，15、30、60 分钟后分别可重试，总计最多四次。通过 `cl_moment_art` 的 `attempts`、`next_attempt_at` 和图片是否为空检查进度。查询需显式限定工作区，勿读取图片字节或材料正文用于诊断。
