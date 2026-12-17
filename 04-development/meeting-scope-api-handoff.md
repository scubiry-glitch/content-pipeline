# 会议分析后的归属与跟进｜接口需求与开发交接

2026-12-18 · 需求稿 v1 · 对照本地代码 `15eebc07` · 接手方为会议、知识库、规划、前端和测试负责人

> 2026-12-18 更新 · A–F 已完成[本地验收](meeting-scope-api-acceptance.md)。下文保留原始需求口径，当前接口以 [OpenAPI](../api/openapi.yaml) 和验收记录为准。

**首批交付目标**是让用户打开会议库就能看清哪些会漏了、为什么推荐某个项目、证据在哪里，并能一次完成确认、改选或暂缓。处理后，会议详情、分组列表与故事线读取应反映同一决定。没有合适建议的会议也必须能处理。

本文约定待开发的接口与验收标准，未改变运行行为。ADR-008 S1.4 / S5.2 保持暂停。首批不开放自动绑项目、自动建分组、历史批量回标、自动派单或生产配置写入。无需先达到自动归属 95% 才能交付人工审核。

## 1. 接手时先看什么

[阶段复盘](../03-architecture/ADR/008-scope-retrospective.md)解释了为什么不能按候选票数自动绑定。[执行进度](../03-architecture/ADR/008-execution-progress.md)记录验收状态。[试点记录](../03-architecture/ADR/008-pilot-plan.md)保留回退条件。以下为 2026-12-18 原工作区匿名只读快照，供需求定界，不作固定测试真值。

| 观察 | 说明接口需要解决什么 |
|---|---|
| 45 场可见会议，44 场最近一次运行成功，1 场没有匹配运行 | 无运行、分析中、失败和分析成功后无候选应分别展示 |
| 23 场有项目，12 场有相关方，两者均有 6 场，两者均无 16 场 | 按会议计数，项目和相关方独立判断，不能按建议条数算完成率 |
| 22 场无项目，19 场有项目建议，另外 3 场没有。其中 2 场已有成功运行 | 从可见会议出发查询，不能从项目成员、成功运行或建议表出发 |
| 38 场共 113 条待审建议。19 场的项目首选中，10 场仅凭共同参会人，4 场仅凭提及 | 按场审核，显示证据强弱，不能把排名当置信度或直接批量采纳 |
| 主体、故事线生长和自动打标未启用。原项目已有 8 场 | 受限试点只允许给已归入该项目的会议补相关方，无法覆盖项目外的新会。收件箱依工作区权限读取，不扩大试点写入范围 |

**统计口径要分开。** 已有分组、人工确认、系统自动写入、待审建议分别统计。自动生成的有效相关方标签可以满足 ADR-008 的单场 Scope 覆盖口径，但项目仍可能待确认。没有项目也不妨碍查看已有决策、风险与承诺。

## 2. 接口清单与实施顺序

下文 `M` 代表 `/api/v1/meeting-notes`，`K` 代表 `/api/v1/knowledge`。“新增”表示交接时需要开发的契约。原接口不改路径，不移除字段。新接口在模块路由注册。

| 编号 | 优先级与处置 | 方法与路径 | 交付结果 |
|---|---|---|---|
| A | P0 先修现有接口 | `POST M/scope-suggestions/refresh` | 重算只改待审建议，不能顺带做正式分类或故事线写入 |
| B | P0 新增 | `GET M/scope-inbox` | 会议库、首页共用的按场队列、各项缺口计数、分析异常 |
| C | P0 新增 | `GET M/meetings/:id/scope-review` | 会议详情、审核抽屉共用的绑定、建议、依据、冲突、可执行动作 |
| D | P0 新增 | `POST M/meetings/:id/scope-decisions` | 单场单次明确决定，涵盖无候选手选、暂缓、版本检查和重试 |
| E | P0 复用并补检查 | `GET K/storylines/board`、`GET K/storylines/:id/detail`、`GET K/nodes/:id/evidence` | 会议与知识库共用一套可追溯的只读结果 |
| F | P1 后续 | 主体履历、反馈影响预览、履约与规划接口，见第 8 节 | 形成可核验的业务记忆，保留人工决策权 |

前端调用顺序为 B → C → D → 重新读取 B、C 及当前打开的 E。A 只在用户明确要求重新计算时调用。打开页面、切换视角、展开来源或重试 GET 都不得触发分析、模型请求或写操作。

### 继续使用的旧能力

| 已有接口 | 复用边界 |
|---|---|
| `GET M/scope-suggestions`、`GET M/scope-suggestions/stats`、`GET M/scope-suggestions/selection`、`GET M/scope-suggestions/targets?kind=project` | 保留旧页面与目标选择器，kind 可选 project 或 client。原列表按建议分页，不能推导无候选会议总数 |
| `POST M/scope-suggestions/:id/accept`、`POST M/scope-suggestions/:id/reject`、`POST M/scope-suggestions/:id/replace`、`POST M/scope-suggestions/batch` | 复用决定事务和验证规则。原批量上限 50 条，保留 processed、skipped。新页面首批不做跨页一键确认 |
| `GET M/meetings/:id/scope-bindings`、`POST M/scopes/:id/bindings`、`DELETE M/scopes/:id/bindings/:meetingId` | 原有查绑、手工维护和纠错继续可用。人工更正必须影响审核版本，不能让旧建议覆盖新决定 |
| `GET M/scope-candidates` 及其刷新、裁定接口 | 发现可能需要新建的分组。与给现有分组推荐会议分开，禁止从审核 GET 自动调用候选刷新 |
| `GET M/meetings/:id/detail`、`GET M/runs/:id/staged-report` | 已有分析详情与运行诊断。收件箱只显示状态和入口，不自动补跑 |

## 3. 通用契约

- 工作区从认证上下文取得。若旧接口接收 workspaceId，只能用于一致性校验。查询、聚合、证据、历史引用、目标选择、批量选择和决定均显式限制工作区及用户可见范围。不得用分组关系授予访问权限。
- 可见会议沿用会议库的授权、保密、隐藏、删除和归档过滤。先过滤再计数分页。建议、旧会与原话同样校验，不能在 reasons 文本、人数、摘要或链接中透露已不可见资料。切换工作区立即清除旧响应和选中项。
- 新接口成功返回 `{data,meta}`，顶层 meta 遵循 [ViewMeta](../webapp/src/shared/viewMeta.ts)。时间戳为带时区 ISO 8601，业务日期为 YYYY-MM-DD 或 null。所有对象 ID 由服务端返回，前端不解析其内部格式。敏感读取使用 `Cache-Control: no-store`。
- 真空集用 `display_state=empty`。次要来源不可用时用 `degraded`，标示缺失字段，数量未知用 null。无法确定权限、当前绑定或决定版本时禁止提交。核心依赖失败返回 503，不能把错误包装成“已处理完”。
- 新接口错误用 `{code,message,requestId}`。400 参数非法，401 未登录，403 已知资源无操作权限，404 不存在或不可见，409 状态冲突，422 目标类型或动作组合非法，503 依赖不可用。日志仅记请求标识、动作、错误码、计数和耗时，不记原话、会议标题或认证信息。

## 4. A｜先隔离建议刷新与正式写入

[现有刷新路由](../api/src/modules/meeting-notes/routes/scopes.ts)调用 [refreshWorkspaceSuggestions](../api/src/modules/meeting-notes/scope/suggestTriggers.ts)。当前共享入口在策略允许时会先执行 reconcileTags，再记录故事线生长，最后才刷新建议。传入 meetingIds 也不能约束前面的整轮分类。**这是启用开关后的潜在副作用，当前工作区未开启。**

1. 沿用请求 `{meetingIds?: UUID[]}`。指定时为 1–500 个 ID，去重后仅处理圈定的可见会议。越权 ID 整批拒绝，空数组报 400。省略字段才按原接口处理允许范围。试点取交集，空交集返回零，不得退回全区。
2. 保留顶层 `meetings,suggested,written,removed` 并补 meta。前两项分别为参与评分和产生候选的会议数，后两项为待审建议写入和移除条数。不能将 written 显示为正式打标数。
3. 把手动刷新与会议完成、夜间任务的编排分开。手动刷新只维护 pending，保留已采纳、驳回、暂缓、人工锁定和排除。不得改变正式分组、主体、故事线事件、权限、规划或触发自动回标。相同输入重算后候选内容稳定，不重复生成记录。
4. 后台分别判定主体发现、故事线生长、建议刷新、首次分类、历史回标的有效权限。后两项独立关闭，缺失新配置不能扩大旧权限。首批不增加公开开关写接口，不调用初始化脚本。合并前验证旧配置兼容、暂停和试点内外行为。

## 5. B｜按会议查看缺口

`GET M/scope-inbox?filter=missing_project&limit=25&offset=0`

| 参数 | 约定 |
|---|---|
| filter | 单选 `all / needs_review / analysis_attention / missing_project / missing_client / pending / no_project_candidate / conflict / deferred / complete`，默认 needs_review |
| q | 可选，标题检索，去空白后至多 200 字符。首批不搜原文 |
| limit、offset | 默认 25、0，limit 为 1–100，offset 非负。入库时间倒序，同时间按 meetingId 倒序。每场一行，同场建议不拆页 |

默认跨当前授权工作区查询，不继承页面当前项目筛选。首批不接收 scopeId，避免漏掉未绑定会议。总数与分页在同一读取快照内生成。counts 应用 q 和权限过滤，忽略 filter 与分页。total 是选中 filter 后的会议数。以下为虚构的单场应答。

```json
{
  "data": {
    "counts": {
      "all": 1, "needs_review": 1, "analysis_attention": 0,
      "missing_project": 1, "missing_client": 0, "pending": 1,
      "no_project_candidate": 0, "conflict": 0, "deferred": 0, "complete": 0
    },
    "total": 1, "limit": 25, "offset": 0,
    "items": [{
      "meetingId": "00000000-0000-4000-8000-000000000001",
      "title": "样机交付复核", "meetingDate": "2026-12-10",
      "analysis": {"state": "succeeded", "runId": "00000000-0000-4000-8000-000000000002"},
      "project": null, "clients": [{"id": "00000000-0000-4000-8000-000000000003", "name": "示例供应商"}],
      "pending": {"project": 2, "client": 0},
      "flags": ["missing_project", "pending"], "deferredKinds": []
    }]
  },
  "meta": {"source": "staged", "freshness": "2026-12-10T06:30:00Z", "display_state": "ok"}
}
```

**筛选规则**

- analysis 取最新会议级分析运行，按 createdAt、runId 倒序，排除非会议级任务。状态沿用 queued、running、succeeded、failed、cancelled。无记录为 missing 且 runId=null。missing、failed、cancelled 进入 analysis_attention。运行中不报失败。若最近失败仍有旧版结果，标明过期，不能当本轮成功。
- project 为一个有效分组摘要或 null，clients 为去重数组。若历史异常出现多个有效项目，置 conflict，详情返回全部冲突项，禁止任选一项。missing 按有效绑定数为零判断。pending 按至少一条可见待审建议判断。no_project_candidate 指项目为空且没有有效项目建议，保留无运行会议。
- conflict 表示有明确矛盾，如多项目生效、建议与人工排除冲突、来源对同一事项给出互斥归属。仅有多个候选不算冲突。完整证据不足用“待核实”，不推断冲突。
- needs_review 包含分析异常、冲突、任一未暂缓的缺项或待审项。暂缓按种类处理，不屏蔽另一类，也不抹去缺项统计。complete 要求分析成功、项目和相关方均有、无待审和冲突。此处是流程状态，不用于衡量归属正确性。各筛选可重叠，不将其相加求总数。

## 6. C、D｜核对证据并作出决定

### C · GET M/meetings/:id/scope-review

一次请求返回下列 data，不要求前端逐条遍历候选再查旧会。无候选也返回 200 和可选动作。会议详情和收件箱共用同一组件。

| 字段 | 最小契约 |
|---|---|
| meeting、analysis、reviewVersion | 会议摘要和 B 的运行状态。reviewVersion 为不透明版本，覆盖有效绑定、待审建议及证据、人工决定与排除。相同内容的夜间刷新不应仅因时间戳变化使决定过期 |
| bindings[] | scopeId、name、kind、origin、locked。kind 为 project 或 client。origin 为 manual、automatic 或 unknown，不能仅凭已有关系推定人工确认 |
| suggestions[] | id、scopeId、name、kind、rank、score、reasons[]、evidenceIds[]。沿用 mention、people、storyline 三类信号。score 是排序分，禁止显示为概率 |
| evidence[] | id、type、meetingId、sourceId、anchors[]、occurredAt、excerpt、stance。type 为 turn、stage_fact、prior_meeting 或 decision。stance 为 support、oppose 或 context。缺精确引文时 anchors 为空、excerpt 为 null，显示可用的来源层级 |
| conflicts[]、deferredKinds[] | 冲突码、关联建议和可见证据 ID，暂缓的归属类型。无数据返回空数组。决定前刷新权限，失效的引文不可沿用 |
| allowedActions[] | 每项含 action、kind、可选 suggestionId。按权限、锁定和当前状态计算，界面按此启用操作，服务端提交时再次校验 |

一个共同参会人或正文提及只能解释推荐原因。没有可定位原话就只展示信号，不生成仿引文。历史证据须能跳转到获授权的会议或发言。正文修订导致位置失效时，退回来源页并说明原因。

以下为 C 的一条虚构建议和关联原话，节选自 data。这里的原话只证明参与，前端不能显示为已确认项目。

```json
{
  "reviewVersion": "review-v7",
  "suggestions": [{
    "id": "00000000-0000-4000-8000-000000000005",
    "scopeId": "00000000-0000-4000-8000-000000000006",
    "name": "试制项目", "kind": "project", "rank": 1, "score": 1,
    "reasons": [{"signal": "mention", "text": "正文提及一次", "weight": 1}],
    "evidenceIds": ["e1"]
  }],
  "evidence": [{
    "id": "e1", "type": "turn", "meetingId": "00000000-0000-4000-8000-000000000001",
    "sourceId": "turn-12", "anchors": [12], "occurredAt": null,
    "excerpt": "试制项目的人也参加了今天的复核。", "stance": "context"
  }]
}
```

### D · POST M/meetings/:id/scope-decisions

新入口处理一次用户决定。保留旧路由并复用 [建议事务](../api/src/modules/meeting-notes/scope/suggestRepository.ts) 和 [绑定服务](../api/src/modules/meeting-notes/scope/scopeService.ts)。不得让浏览器串联“先解绑、再绑定、再驳回”。请求头 `Idempotency-Key` 为客户端每次操作生成的 UUID。下例在没有可信项目建议时手选一个已建项目。

```json
{
  "reviewVersion": "review-v7",
  "kind": "project",
  "action": "assign",
  "scopeId": "00000000-0000-4000-8000-000000000004",
  "reasonCode": "confirmed_work"
}
```

| action | 额外必填 | 原子结果 |
|---|---|---|
| accept | suggestionId | 采纳本场同类待审建议，项目唯一，相关方追加。已自动绑定同一目标时转为人工确认 |
| reject | suggestionId | 驳回该建议，后续重算不得按原依据复活，不解绑已有关系，不否定其他候选 |
| replace | suggestionId、scopeId | 驳回所选建议并绑定另一个同类有效目标。若目标也是候选，同步标记采纳 |
| assign | scopeId | 即使无候选也能手选。若目标已有同场待审项，复用采纳逻辑。不得绕过明确排除 |
| defer、resume | 无 | 暂缓或恢复该种类的审核，不绑定、不驳回、不作为负样本。新实质证据或用户恢复才重新提示，单纯刷新不唤醒 |

- 所有动作必填 reviewVersion、kind、action。reasonCode 可选，枚举 confirmed_work、only_mentioned、shared_team、handover、insufficient_evidence、other。首批不要求手输业务资料。将已绑定项目改到其他项目时必须显式提供 `expectedProjectId` 与当前项目匹配并二次确认，否则 409 PROJECT_CONFLICT。锁定、历史多项目或明确排除需先走有权限的纠错流程。
- 一个工作区事务内按现有顺序加锁，复核身份、可见性、版本、建议所属会议、目标类型和状态，记录人工决定、变更前后关系、操作人、依据引用和时间。确认项目后清理同场其他待审项目，不将未选项当人工驳回。相关方操作保留其他相关方。失败整笔回滚。
- 成功返回 200，data 含 decisionId、meetingId、action、reviewVersion（更新后）、bindings、deferredKinds、feedback（disabled 或 queued）。同工作区、操作人、幂等键和相同请求重试复用原结果，先校验权限再检查幂等，不能因版本已变二次执行。异请求同键返回 409 IDEMPOTENCY_CONFLICT。
- 旧版本返回 409 REVIEW_STALE，已处理建议返回 409 NOT_PENDING，归档目标返回 409 SCOPE_ARCHIVED，非法目标返回 422 INVALID_TARGET。前端冲突后重读 C，请用户复核，不自动改选。超时重试沿用原键。
- 同场有多个操作时，每次使用上一次成功返回的新版本。已提交动作单独生效，后续失败不撤销先前成功。前端逐项展示结果，禁止把部分成功显示为整场完成。
- 首批只改变用户明确选择的本场关系。现有 `mn.scope.feedback` 在自动化打开时可能触发重新分类，须与建议更新分开控制。未允许自动回标时不投递会改变其他会议的任务。queued 只表示事务内完成可靠入队，不代表下游成功。旧入口也要验证相同的权限、人工决定和防覆盖约束。

## 7. E｜会议和知识库共用只读结果

两个入口沿用 [StorylineBoard](../webapp/src/apps/knowledge/StorylineBoard.tsx) 和 [知识视图路由](../api/src/modules/content-library/routes/views.ts)。保留原视角，先通过 `view=execution` 打开，不替换原链接。页面参数与 API 参数分开转换。

| 调用 | 输入与返回要求 |
|---|---|
| `GET K/storylines/board` | scopeId 可选。仅会议传 meetingOnly=true，与 source 互斥。since 用带时区时间，first 用 lineId 或历史键，limit / offset 分页。沿用 data.version、items、total、totals、unassigned、profiles 和 followUps |
| `GET K/storylines/:id/detail` | 传可解析的线 ID 或旧键，按需带 scopeId、source。现有详情不接收 meetingOnly，禁止直接复制看板完整查询串。仅会议视角优先展开看板自带的 issues，切到综合详情要显式提示范围改变 |
| `GET K/nodes/:id/evidence` | 必传知识节点 kind，可选 scopeId。使用实际知识节点引用。决策、承诺等账本 ID 不得假冒知识节点 ID，按 meetingId 和 anchors 回到获授权的发言 |

- 同一工作区、同一用户、相同范围、来源、时间和数据版本下，比较两端的 lineId、version、证据集合、当前决定和承诺 ID。分页不改变全局计数。一条证据出现多次按类型和 ID 去重，复述不新增待办，责任移交要保留前序决定和生效依据。
- 展示 assigned、sources 和未归线原因，区分无证据、策略未开启、歧义和读取失败。若现有结果不能区分，给看板 data 补可选 `availability`，分别标明 signals、subjects、growth 的 enabled、disabled 或 unknown，不暴露配置明细。关闭生长仍能查看原始会议和执行事项。
- 确认后先从 D 显示正式决定，再读取同范围看板。投影未更新时提示稍后重试，不能为了更新页面强制重建。未形成故事线时仍显示未归线来源。旧链接歧义时让用户重选，不按标题猜测。来源撤权后详情、计数、缓存和旧链接同步失效。

## 8. F｜后续接口边界

本地实现沿用下列路径，另加 `GET M/meetings/:id/scope-follow-up` 供审核面板和规划卡按需读取当前可见依据。首批 B、C、D 可独立运行。

| 需求与拟议调用 | 输入、输出和限制 |
|---|---|
| 主体档案，先复用 `GET M/scopes/:id/people`、`GET M/scopes/:id/role-trajectory`，不足再补 `GET M/subjects/:id/history` | 按主体类型、稳定 ID、asOf 查询。返回别名、关联项目、委托方、执行方、有效起止时间、来源引用、明确确认或推断状态。人物、机构和项目不能仅凭同名合并。相关方分组不等同于公司实体 |
| 反馈影响预览，拟增 `GET M/scope-decisions/:id/impact` | 按可见决定读取受影响的历史会议、候选变化、冲突、被锁定而跳过的原因和计算时间。明确区分尚未计算、结果为空和失败。只预览，不回写。纠错或撤销后旧证据不再支撑新推荐 |
| 业务澄清，拟增 `POST M/scope-decisions/:id/clarifications` | 仅在用户主动补充时记录事项 ID、适用边界、交接时间、引用和版本。人工确认一场会不能自动推广为长期项目规则。必须可更正、可追溯，不把模型猜测写成已确认事实 |
| 承诺跟进，复用 `GET M/today/stats`、`GET M/today/follow-ups`、`GET /api/v1/ceo/planning/commitments/triage` | 以账本承诺 ID 去重，保留责任人、到期日、状态、原会和故事线版本。状态变更仍走现有 `PATCH /api/v1/commitments/:id/status`，不从分组决定推断履约 |
| 规划回链，复用 `GET /api/v1/ceo/planning/goal-board` 和 `GET /api/v1/ceo/planning/daily-focus/v2` | 规划卡回到同一承诺、来源和线版本。读取变化可提示复核，不改变已确认目标、派单或发通知 |

模块间只通过各自 index.ts 的公开契约读取。反馈从当前事实重新计算，不重放过时用户选择。事件须可去重、重试、查失败状态。新增持久化若有需要，单独设计工作区隔离、RLS、幂等迁移与回退，不在本文执行。

## 9. 联调与发布验收

使用虚构工作区和固定时钟。以下均为待验收用例。单元测试模拟 DB 和模型，真实事务与并发只在隔离测试库验证。

| 编号 | 准备与动作 | 必须观察到 |
|---|---|---|
| 01 | 建 5 场，分别无运行、失败、成功无建议、成功有两条项目建议、成功且双类齐全。前 4 场均无绑定 | all=5、analysis_attention=2、missing_project=4、no_project_candidate=3、pending=1、complete=1。第 4 场只占一行 |
| 02 | 对 01 每页取 2 场，切换筛选、搜索标题、从项目页进入收件箱 | 同一快照不重不漏，缺项统计不随分页变化，项目外授权会议仍可找到 |
| 03 | 只有共同参会人，或旧会引文已不可见 | 只给可见理由和可用定位，不补造引文，不泄露旧会存在，不默认选中 |
| 04 | 无建议手选项目，再确认两个不同相关方 | 一个项目、两个相关方。项目详情、会议库与审核结果一致。人工处理不计自动覆盖 |
| 05 | 驳回、暂缓、重新计算、再恢复 | 驳回项不反弹，暂缓不变成驳回，另一类照常提示。刷新不改变任何正式归属 |
| 06 | 两端打开同一版本，甲改选后乙提交旧决定，甲再因超时重试 | 乙收到 409，甲原键相同请求返回原结果。只有一次业务变更与一次应发事件 |
| 07 | 建议刷新分别在全关、全开、暂停、受限试点、试点为空时执行。分别指定单场和省略列表 | 对账正式绑定、主体、故事线、事件和目标变更均为零。指定单场不改其他会议建议，不越过试点 |
| 08 | 用户撤权、跨工作区伪造目标、隐藏来源后重试或批量提交 | 不返回越权内容和数量，任何写入口都不能越权，幂等回执也不泄露旧数据 |
| 09 | 决策复述、明确替代、关联承诺、同名不同目标、无分组风险各一组 | 两端同范围来源一致，保留历次依据，复述不增待办，不错误合并，原始风险可见 |
| 10 | 下游失败、夜间重复投递、关闭新入口后从旧页面再看 | 明示降级或待更新，已提交的人工决定不丢失。旧入口可用，重试无重复关系 |
| 11 | 构造未决项目和相关方各一条，同一场只暂缓项目 | 仍进入 needs_review，计入 deferred。相关方处理后项目缺口仍在，恢复后重新提示 |
| 12 | 已有项目或锁定，旧页批量处理同时发生，新页尝试改选 | 无明确替换确认、版本过期或锁定时不得覆盖。失败不留下半个决定 |

### 开发交接顺序

1. **后端先交 A**。在 [模块路由](../api/src/modules/meeting-notes/routes/scopes.ts) 及 [触发器](../api/src/modules/meeting-notes/scope/suggestTriggers.ts) 补副作用回归，先证明旧行为再修复。核对夜间任务和会议完成事件未被误关。
2. **前后端联调 B、C**。先冻结成功、无候选、降级和无权四类响应样例，补 [OpenAPI](../api/openapi.yaml) 和 [前端类型](../webapp/src/api/meetingNotes.ts)。在 [会议库](../webapp/src/prototype/meeting/Library.tsx) 保留旧入口，复用 [审核组件](../webapp/src/prototype/meeting/SuggestionReview.tsx)。列表一次拉取，不逐会查询。
3. **接入 D，再对账 E**。用隔离库检验幂等、事务、纠错和越权。对照 [看板投影](../api/src/modules/content-library/views/storylineBoard.ts) 与两端链接，记录读延迟、建议处理成功与冲突、旧入口恢复结果，不记录敏感内容。
4. **发布前交付**接口差异、契约与组件测试、隔离库结果、权限与回退演练记录。出现越权、刷新误写、人工决定被覆盖或证据失真，停止切换。回退先恢复旧入口并停用新增写路径，保留已确认决定和审计。部署、配置修改及生产修复另行确认。

**首批完成判据**为 01–12 在隔离环境逐项通过，旧前端兼容，用户能从无项目会议完成一次有依据的人工归属并回查来源。独立历史回放和双 95% 自动化目标按 [ADR-008 原计划](../03-architecture/ADR/008-execution-plan.md) 单独验收。
