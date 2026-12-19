# ADR-008 · 图谱视角的数据结构审查

> 2026-12-19 后续实现与本地验收见 [G11 图谱视角](008-g11-graph-angles.md)。下文保留当时的提案。

2026-12-19 · 配套[图谱推荐视角与故事线动态页签](008-g8-graph-routing-design.md)。按本地迁移、读写代码和前端契约审查，未查询线上表结构。以下新增字段、接口和表均为提案。

**优先补齐“一个问题怎样反复查询”和“哪些具体证据支持这次结果”。** 现在已经能从事实得到故事线，也能把线按主体或议题展示。要让视角随会议更新，需要独立表达观察条件、当次结果、个人页签三个对象。首轮只读试验不需要迁移数据库。

## 一、直接影响首轮验证的结构

| 位置 | 当前限制与具体后果 | 建议 |
|---|---|---|
| [前端目录请求](../../webapp/src/apps/knowledge/storiesApi.ts)与[后端路由](../../api/src/modules/content-library/routes/views.ts) | `lens` 固定为 index、discovery、leads，`basis` 固定为 change、recurring。现有 perspectives 严格排除 q 和 source。前端搜索或筛选来源会改走普通列表，无法保证仍在指定视角内 | 保留 G9 原枚举。动态视角单独接受稳定的 `angle` 引用，搜索、来源、范围和分页在同一次读请求内处理。未知角度不得静默回退全库 |
| [跨线摘要](../../api/src/modules/content-library/storylines/perspectives.ts) | `related` 按对方线键、方向、关系去重。两条线之间同类关系指向两个不同决定时只留一条摘要。无法从中还原哪个决定有多条线共同依赖 | 从通过可见性与归属校验、尚未折叠的关系生成两份输出，保留旧摘要，另按具体事项聚合。保留双方类型与 ID、关系方向、会议、日期、原话位置和线键 |
| [视角分桶](../../api/src/modules/content-library/views/storylinePerspectives.ts) | 一条线的 `quality` 只有一个取值，`event` 至多一条。当前分类适合目录排序，同一条线可能同时涉及多项交付、反证与移交 | 输出按视角和线组织的 `matches[]`，每项有独立依据。不要给线增加唯一的 angle_id，也不从主分类反推完整关系 |
| [知识投影](../../api/src/modules/content-library/views/projection.ts)与[透视分析](../../api/src/modules/content-library/views/pivot.ts) | `subjectIds`、`topicId` 和 `groupIds` 属于整条线。透视统计遍历线与成员的配对，主体维度读线上的主体。由此把某人关联到线内每一项承诺会误判责任 | 复用维度做候选召回。角色、承接和关系必须落实到具体事实。分别计去重线、事项、来源及挂载。只有线级证据时仅展示分类 |
| [导航](../../webapp/src/apps/knowledge/storylineNavigation.ts)与[分页](../../webapp/src/apps/knowledge/useStorylineIndex.ts) | 目录和跨会重点为固定导航。`tab` 已用于单线详情，`view` 还需兼容执行跟踪。只对当前加载卡片筛选会漏掉后页的共同依据 | 目录页使用独立的 `angle` 参数。切换视角、条件版本、范围、来源、搜索时取消旧请求并重置分页。单线 `line` 和 `tab` 继续可深链 |

### 推荐查询与返回值

以同一项验收决定为例。以下为示意，标识均为虚构。模板只允许查询已支持的关系方向和类型，服务端校验决定、线和来源的访问权。示例只查询[直接依据](../../api/src/modules/meeting-notes/runs/staged/prompts/align.ts)关系，两项后续决定分别来自不同会议。`implements` 属于同场落实，不能充当跨会依据。

```json
{
  "definition": {
    "version": 1,
    "template": "decision_references",
    "anchor": { "kind": "decision", "id": "d1" },
    "relations": ["based_on"],
    "direction": "incoming"
  },
  "result": {
    "distinctLines": 2,
    "matches": [
      { "lineKey": "line-a", "from": "decision:d2", "to": "decision:d1", "rel": "based_on", "meetingId": "m2", "turn": 7 },
      { "lineKey": "line-b", "from": "decision:d3", "to": "decision:d1", "rel": "based_on", "meetingId": "m3", "turn": 12 }
    ]
  },
  "preference": { "angleId": "a1", "label": "安全验收影响", "position": 1 }
}
```

- **定义**保存模板、版本、锚点、方向和受限参数。对集合参数排序去重，连同工作区、Scope 和固定来源生成稳定指纹。标题、推荐排序、时间、当前命中的线和原话不参与指纹。更改标题只改展示。跟踪另一个决定需新的定义。
- **结果**按本次权限和最新证据计算，附命中理由与引用。原线键和阅读身份沿用 [identity](../../api/src/modules/content-library/storylines/identity.ts)。同一线有多条证据只计一条线。推荐门槛与查询条件分开，固定后从两条降至一条仍展示剩余结果，降至零条保留空态。
- **偏好**由当前用户管理。个人关闭、改名、排列与忽略分开处理。忽略只记该建议的证据版本，不能随日历翻页或排名变化反复提醒。固定保存查询条件，不保存本次结果、原文或访问权。

### 首版读契约

复用[可见事实读取](../../api/src/modules/content-library/views/storylineEvidence.ts)和会议模块经公开入口提供的[业务关系](../../api/src/modules/meeting-notes/l3/businessRelations.ts)。在内容库内部共享 G9 的有效关系、原话位置、同场副本、项目兼容、端点唯一性与撤回判断。没有来源端点的纯汇报保留原回查路径，不能充当第二条线。禁止直接从浏览器拼接多页数据。

1. `GET /api/v1/knowledge/storylines/angles` 返回当前范围的建议，包括稳定引用、问题、推荐理由、去重计数、示例证据和证据版本。首版可从当前可见候选重算引用，无需存储。临时引用失效可重新选择。
2. `GET /api/v1/knowledge/storylines/angles/:id` 返回相同定义下的线卡片及命中证据，支持 `scopeId`、`source`、`q`、`first` 和分页。范围与来源先约束证据，视角完整计算后再做文字搜索与分页。搜索不能改变推荐条件。超出视角但仍可读的深链单列，禁止混入命中数。
3. 两个接口沿用工作区鉴权、只读快照、ViewMeta 和 no-store。每次重新核对访问权，不返回范围外标题、计数和推荐理由。权限丢失、锚点不可见和不存在统一提示不可用，禁止自动扩大范围。翻页期间投影版本改变时刷新列表，避免新旧页混算。读取不写生长日志、账本或 Scope。
4. 保存版本启用后，已固定的引用独立于当前推荐榜解析。结果仅引用已授权的原线，打开详情复用原链路。若作用范围不一致，提示切回有权限的原范围或显式创建新视角。缓存与请求状态按工作区、当前用户、范围和定义版本隔离。

### 用新增会议验证动态更新

| 依次发生的变化 | 当前视角应见的线 | 不能发生的事 |
|---|---|---|
| m2、m3 的后续决定都明确基于 d1 | A、B | 把 d1 所在线计作第三条后续工作 |
| m4 在 C 线上只提及相同供应商，m5 在 D 线上引用了同名的另一个决定 | A、B | 依据名称给 C、D 补关联 |
| m6 在 E 线上明确引用 d1，同一会议重投一次 | A、B、E | 复制 E 或另建页签 |
| 撤回 m3 的关联，当前用户失去 m6 的访问权 | A | 泄露 E 的标题或数量，清除用户固定的视角，删除原线 |
| d1 已不可见 | 视角不可用 | 保留旧标题对外展示、用同名决定替代或回退到全库 |

## 二、从主体到路由，哪些结构需要拆开

### 内核保留哪些职责

后续实现见 [G10-主体身份](008-g10-subject-identity.md)。以下保留改造前的调查和设计依据。

沿用 [ADR-006 §8](006-unified-modular-architecture.md) 和 [故事线单写约定](006-lineage-transfer.md)。跨模块使用与内核所有权分开判断。内核不依赖业务模块。下面是目标边界，花名册迁移仍需独立计划。

| 对象 | 内核承担 | 业务模块承担 |
|---|---|---|
| 主体 | 工作区内的稳定身份、规范名、别名、同名消歧、合并与撤销、旧 ID 解析 | 各来源提议候选并保存原话。委托、履约、任职等关系分别保留时间与业务出处 |
| 花名册 | 复用人物身份与别名，保留明确不同人的判断 | 会议识别发言人、参会、称呼、角色和交接。花名册作为人物视图，可供其他模块通过公开接口读取 |
| 故事线 | 提供议题与主体引用、事件和契约基础设施 | 知识库统一负责归线、生长、分支、合并与索引。会议与工作规划按权限读取同一条线 |
| Scope | 复用已确认对象的标识和名称 | 会议负责判定某次会议和项目或相关方的关系。识别出公司不等于它参与了该事项 |

### 1. 主体 ID 的来源不同

| 来源 | 当前身份 | 风险 |
|---|---|---|
| [会议主体履历](../../api/src/modules/meeting-notes/scope/subjectHistory.ts)与[机构查询](../../api/src/modules/meeting-notes/scope/followFacts.ts) | 人物来自 `mn_people`，项目来自 `mn_scopes` 的 project，机构来自注册表中 company、org、organization 角色 | 同样是 UUID 也不能假定与图谱主体 ID 相同。项目身份和本次阅读选用的 Scope 要分别传递 |
| [图谱注册表](../../api/src/db/migrations/050-kernel-registry.sql)与[领域归属](../../api/src/db/migrations/051-registry-subject-domain.sql) | 图谱主体为 entity 下的 subject 角色，有名称、别名、合并记录及单个显式 domain_id | 无法仅据此推断它对应哪位人物、哪家公司或哪个项目。主领域可保留，多角度阅读无需强改主领域 |
| [会议主体生长](../../api/src/modules/meeting-notes/scope/subjectGrowth.ts) | 有匹配时用注册 ID，否则可能生成 `subject:` 加工作区与规范名称的摘要 | 推断身份可能随确认、改名而变化，不能作为已确认主体的 UUID 写入挂载表 |

先在模块公开契约中统一传递 `{kind, id, origin, resolution, evidenceRefs}`。通过已有明确映射、历史合并和审核记录解析到规范身份，缺少映射时保留候选。一个名称命中多个主体时保留歧义，禁止按同名自动合并。多源映射确有缺口时再增加带来源、有效期、确认人和撤销记录的对应关系。主体履历持有角色变化，图谱仅引用。跨模块不直写对方的表。

### 2. 路由词表同时参与主体识别

[路由输入](../../api/src/modules/content-library/storylines/routingInputs.ts)已读取规则的主体与议题 UUID，但又把 `subjectsAny` 加入主体词典。注册名称和会议推断画像分别解析，再按字符串并集汇总。[规则匹配](../../api/src/modules/content-library/storylines/ruleRouting.ts)按主体名称查找可用规则。[归属计算](../../api/src/modules/content-library/storylines/aggregationRepository.ts)还会按 ID 或名称合并画像，再由名称反查 ID。跨来源同名有歧义时，字符串集合不能表达哪一项已经确认。

2026-12-19 对同一所有者默认工作区做匿名只读核对。只取主体与议题合并后仍确认、非保留的 28 条规则，按注册表的规范化键比较 `subjectsAny` 原始条目。按目标主体标准名、目标主体别名或历史名、其他确认主体、未匹配的顺序互斥统计。97 项中分别为 24、0、14、59 项。最后 59 项去重后 58 个词，集中于 5 条规则。这个统计按配置项计，未包含 `matchAny`，也没有把会议推断画像视为已确认身份。不能据此判定 59 项都是漏登记的别名，或判断其业务正确性。

举例，“青禾集团”和经确认的“青禾”可以指向同一主体。“青禾旗下的乙公司”若有独立身份，应保留两个主体及其有依据的关系。“回款”描述业务议题。可以让两家公司分别参与回款方向的召回，不能把乙公司或回款写成青禾的别名。启用持续生长时，非主干路由还会使用**议题别名**匹配事项，这与主体别名分属两个对象。

- 主体侧统一处理别名、同名冲突、历史合并、原话和角色，返回带类型的候选。路由侧按规范身份引用主体，保留议题、上下文、排除、优先级、主干与项目边界。历史词先区分全局别名和仅本规则适用的提示词，无法唯一映射时保留原行为并标记待核。
- 保留 [content_dashboard_config](../../api/src/modules/content-library/migrations/021-dashboard-config.sql) 的旧规则标识、OKR 引用及兼容解析。规则预览不能通过删除整行同时撤掉识别词。规则命中解释记录所用版本和实际路径。旧记录缺原因时不得事后编造。
- 做同一快照、同一到达顺序的四组对照。现有识别和统一识别各跑一次全规则、一次关闭待测规则。**每种识别下先冻结候选，再切换业务匹配。** 分别报告主体识别命中、冲突、归线新增、转线、误绑和无参照，分列历史保护与真正新增。以人工独立参照核对，避免用规则输出充当答案。

## 三、进入目录治理时再处理的结构

| 现状 | 为什么不宜直接复用 | 拟议变化 |
|---|---|---|
| [主体修正表](../../api/src/modules/content-library/migrations/025-graph-subject-assignments.sql)按工作区、可空 Scope、线键唯一，归属投影有人工值时用单元素数组替换 | 无法表达“保留甲为主分类，同时补挂乙”，还可能把原关联从展示里抹去 | 旧记录继续解释为替换。新增挂载明确区分主分类、附加分类与排除，原始事实关系独立保留。禁止把目录挂载当作责任关系 |
| [存储线](../../api/src/modules/content-library/migrations/013-storylines.sql)和[议题字段](../../api/src/modules/content-library/migrations/022-storyline-topics.sql)使用行 UUID 与单个 topic_id | [自动发现](../../api/src/modules/content-library/storylines/discovery.ts)可在无存储行、无确认议题时生成线，键由边界与议题等输入计算。强制外键到存储行会漏掉这些线 | 保留主要议题，按现有工作区、范围、投影线键引用目录对象。合并解析旧键，拆分给出可见候选，失配待核。动态视角以问题条件重算，不依赖固定线名单 |
| [确认目标](../../api/src/modules/content-library/migrations/026-storyline-editorial.sql)有 Scope，[另一套目标记录](../../api/src/modules/content-library/migrations/027-storyline-goals.sql)按工作区和线键存储。G9 用非自动线、范围内确认目标或固定成员推导 indexed | 目标、固定证据、共享索引和个人页签含义不同。取消某个目标也未必退出索引 | 保留 G9 默认及推导理由。管理者显式选择默认、纳入、退出作为目录覆盖，按范围记录操作者、版本、理由并可恢复。个人固定页签不改任何目标 |
| [诊断](../../api/src/modules/content-library/storylines/diagnostics.ts)的 status 取首个标志，G9 的 phase 汇总归档、执行和时间 | 单一字段无法同时表达近期无消息、仍有未结事项、分类缺失、停止关注 | 读侧分开返回索引依据、分类缺口、最后证据时间、业务状态和归档决定。保留旧字段兼容。缺少确认议题不单独判归错线 |
| [语义分组](../../api/src/modules/content-library/migrations/017-storyline-semantic.sql)、[重整快照](../../api/src/modules/content-library/migrations/033-storyline-reorg.sql)与[生长日志](../../api/src/modules/content-library/migrations/044-storyline-growth-journal.sql) | 分别表示一批输入的结果、成员差异和会议到达时的归属。没有个人页签的条件、所有者或顺序 | 继续承担原有职责。推荐与浏览不回写这些表，不新增一套故事线或永久保存推荐结果 |

## 四、最小持久化与验收

首轮直接按可见投影计算临时视角。若验证有价值，先只做个人保存。建议一张 `content_storyline_saved_angles` 表，一行代表一名用户在一个范围内保存的查询，包含工作区、用户、可空 Scope、稳定 ID、模板版本、受校验定义、定义指纹、显示名、顺序、偏好状态、忽略时的证据版本与修订号。按工作区、用户、范围、指纹去重，空 Scope 也要唯一。共享模板需要独立发布能力时再分离定义与个人偏好。

目录覆盖和多挂载各有不同的写权限与唯一约束，后续分开实施。新表要求 workspace_id 非空、显式租户过滤、启用并强制 RLS。用户标识取自会话，写入校验范围、主体、修订号和操作权限。迁移仅在隔离本地库执行两次验证。原入口可独立恢复。

验收用例覆盖同一线对的两个决定、同名不同主体、同一主体多个项目、仅一条相关线、范围外第二条线、重复会议、副本、来源撤回、锚点失效、旧键拆合、固定后新增和移出、后页才有第二条依据、双用户偏好隔离及搜索返回。用虚构数据测试隔离。对照原目录的找全率、误报、耗时与首屏开销，单独核对浏览前后 G8 成员和执行账本完全一致。
