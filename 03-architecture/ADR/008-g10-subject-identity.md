# ADR-008 G10-主体身份 · 统一主体身份与路由解耦

2026-12-19 本地验收。基线 `13bfa641`，独立分支 `feat/adr008-g10-subject-identity`。沿用本次指定编号，以名称区别于[原承诺证据 G10](008-g10-action-evidence.md)。本目标承接 [G8 数据审查](008-g8-angle-data-review.md)中的身份与路由部分。Scope 覆盖率目标保持暂停。

## 一、业务边界

| 职责 | 归属 | 本次落地 |
|---|---|---|
| 判定称呼指向谁 | [内核注册表](../../api/src/kernel/registry/identity.ts) | 按工作区、来源和类型解析。规范名、别名和历史名跟随合并，撤销后按当前注册记录重新解析。多义、被拒、跨区和无确认终点的合并链不提供确定身份 |
| 记录人物、参会和项目事实 | [花名册](../../api/src/modules/meeting-notes/review/peopleRosterService.ts)和[会议主体目录](../../api/src/modules/meeting-notes/scope/subjectHistory.ts) | 人物共用同一来源引用，项目保留原 Scope ID，机构保留已确认的注册 ID。保留人物履历、角色、原话与现有操作 |
| 管理图谱目录 | [图谱领域投影](../../api/src/modules/content-library/views/domains.ts) | 显式挂载优先。旧目录按同一套身份索引校验名称，冲突项不按列表顺序认领 |
| 决定事项归哪条线 | [知识库路由](../../api/src/modules/content-library/storylines/subjectRouting.ts)与[规则引擎](../../api/src/modules/content-library/storylines/ruleRouting.ts) | 先识别身份，再按议题、排除、优先级、主干和项目约束选择。规则开关不改变默认识别的身份 |
| 生长和聚合 | [故事线归属](../../api/src/modules/content-library/storylines/aggregationRepository.ts) | 议题、自动发现、决策承接和历史成员使用身份引用。无身份字段的旧数据仅允许按唯一名称回查。原索引、规则 ID、OKR 和人工编辑保持有效 |

姓名、别名或参会本身都不能证明某人负责项目。识别出机构也不自动写入 Scope。故事线仍由知识库维护，内核不接管归线和业务历史。

## 二、身份与兼容

引用包含 `workspaceId / kind / id / origin / resolution / evidenceRefs`。来源 ID 在原表中继续有效。花名册的 `content_entity_id` 指向知识实体，不具备图谱确权含义。共享花名册行不借用当前工作区的映射。

图谱对接采用本次定义的显式来源键约定。已确认图谱主体的 `external_key` 可指向 `roster:person:<id>`、`scope:project:<id>` 或 `registry:organization:<id>`。历史来源键可沿同角色合并链解析。仅名称唯一匹配时显示候选，多义时显示冲突。没有写入或替换已有键，保留导入的 `115:*` 和 Scope 原有的 `mn_scope:*`。未做全库迁移，未增加批量确权和编辑映射入口。已有记录能直接关联多少取决于实际映射，当前没有线上统计。

默认路由保留 `subjectsAny` 兼容字段，用 `bindings` 解释每个原词。

| 类型 | 示例 | 行为 |
|---|---|---|
| owner | 已确认简称“青禾” | 按目标图谱主体 ID 召回 |
| related | 已独立登记的乙公司 | 按乙公司 ID 参与该规则，两个公司仍独立 |
| hint | 未登记的“渠道专项” | 只供配置它的规则使用，仍需命中业务条件，标为待核，不进入主体或别名表 |
| ambiguous | 两公司共用的简称 | 暂停该词的身份召回，保留冲突，其他独立证据仍可生效 |

[路由页面](../../webapp/src/apps/knowledge/KbConceptMountsSection.tsx)显示目标主体与词表分类。花名册和主体页区分图谱确认、候选和冲突。新写入的规则成员在事件中记录 `routing.version=2`、身份路径和业务条件类别。原有事件不追补理由。推断画像仍能支持自由发现，不能单凭推断别名获得注册主体路由。

## 三、同一快照四组对照

用[六条虚构样本](../../api/tests/unit/content-library/subject-identity-routing.test.ts)分别运行基线代码和当前代码。每种识别先固定来源与到达顺序，再分别开启全部规则、关闭主规则。参考答案单独给定。归线数仅计当前命中，首次有一项已固定的历史成员，保护项与新成员分开统计。

| 识别 | 规则 | 带主体 | 歧义未认领 | 当前命中 | 相对固定历史新增 | 相对全规则转线 | 与参照不符 | 命中无参照 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 基线 | 全部 | 5 | 1 | 3 | 2 | 0 | 0 | 1 |
| 基线 | 关主规则 | 5 | 1 | 1 | 1 | 1 | 1 | 0 |
| G10 | 全部 | 3 | 1 | 3 | 2 | 0 | 0 | 1 |
| G10 | 关主规则 | 3 | 1 | 1 | 1 | 1 | 1 | 0 |

两条“渠道专项”记录从主体计数中移除。其中一条仍经提示词和回款条件归线，另一条被排除词挡住。共用简称未认领。关闭主规则后乙公司事项转到次优规则，与原参照不符。关闭规则会改变业务分配，仍须预览转线影响。两版固定历史均保留一项。以上验证机制和兼容性，不能推算真实误绑率或 Scope 覆盖率。

## 四、验证与回退

- API 单测 4,845 项，独立实验单测 632 项，前端 836 项通过。API、实验、前端类型检查和前端生产构建通过。构建仍提示部分分包超过 500 kB。
- 一次性 PostgreSQL 17 运行 17 个套件 89 项，覆盖冷启动、百场生长、首条路由接入、跨工作区、历史保护、重复投递、撤回、合并、撤销和工作区回退。另用 PGlite 核验跨区指针、循环、别名、人物映射和画像。测试库只使用虚构数据。修复了一项既有归档集成测试的配置初始化及两个缺失的零值计数断言。
- 复核入口为[路由集成测试](../../api/tests/integration/content-library/rule-routing.db.test.ts)、[人物引用测试](../../api/tests/unit/meeting-notes/g10-roster-identity.test.ts)和[前端展示测试](../../webapp/tests/subject-identity.test.tsx)。测试库用法见[测试分层](../../04-development/testing.md)。
- 默认使用新身份解析。仅当工作区 `settings.contentLibraryQuality.storylineSubjectMode` 明确为 `legacy` 时，路由读取恢复旧名称词典，可能再次将规则提示词计为主体。移除该配置恢复新解析。开关不改注册表、原有事件或人工固定成员。完整代码回退可使用基线版本，无数据库迁移。
- 本次仅本地实现和验收，没有访问真实会议，没有线上发布或配置变更。
