# ADR-006 P0.10 · L2 跨会议关系人工抽样标注表

> 采样时间：2026-12-08T00:12:44.162Z · 请求抽样数：30 · 当前库内 L2 总数：981 · 实际导出：30
> 生成脚本：`cd api && npx tsx scripts/metrics/why-baseline.ts --sample 30 --export-sample ../03-architecture/ADR/006-p010-l2-sample.md`

## 标注说明
- **判定（人工填写）**：`✓` 准确 / `✗` 误连 / `?` 边界不确定
- 准确率计算：`准确数 / (准确数 + 误连数)`，目标 `≥ 85%`

| # | 关系 | 状态 | 置信度 | 源节点 | 目标节点 | 证据摘要 | 判定 (`✓`/`✗`/`?`) | 备注 |
|---|---|---|---:|---|---|---|---|---|
| 1 | `same_as` | active | 0.90 | `mn.commitment` 对方尽快提供一份按其视角排序的合作方向材料，并列出准备工作与建议 | `mn.commitment` 贝壳方向尽快提供一份材料：按己方视角对合作方向排序并列出准备工作与建议 | [{"turn":182,"quote":"你们尽快给我一份材料，按你们的视角把合作方向排个序，也把准备工作和建议列出来"}] | | |
| 2 | `confirms` | active | 0.85 | `mn.meeting` 6bffa0fc-f214-4381-8470-853a6bad8e23 | `mn.assumption` 贝壳AI底座为DeepSeek+vLLM加开源模型私有化部署，可按信创要求全栈国产化 | [{"turn":23,"quote":"国产的你从模型到那个哈姆斯全部国产"}] | | |
| 3 | `reuses` | active | 0.65 | `mn.meeting` 6bffa0fc-f214-4381-8470-853a6bad8e23 | `mn.judgment` d2faba59-8181-4432-a222-c5b8c78bbaa8 | [{"turn":6,"quote":"我们为了促进我们贝壳和江苏省住建厅签的这个战略协议"}] | | |
| 4 | `confirms` | active | 0.85 | `mn.meeting` be74f5d9-9b34-4dbc-9e57-9e120e5660bb | `mn.assumption` 公司核心壁垒是短时真实交易+领先指标（带看、挂牌），而非「全」 | [{"turn":4,"quote":"贝壳带看量/挂牌量是**领先指标**，有预测性——\"最近三个月动态数据\"才值钱"}] | | |
| 5 | `reaffirms` | active | 0.90 | `mn.decision` 1月1日贵阳旅居产品正式上线，一月版本仅含功能和旅游推荐路线，实习链路推迟到明年 | `mn.decision` 贝壳旅居平台拟于2027年1月1日正式面向消费者试运营，3月份正式对外推出贝壳旅居产品 | [{"turn":24,"quote":"确认1月1日正式上线"}] | | |
| 6 | `invalidates` | active | 0.70 | `mn.meeting` eff87d6c-efdd-4dc9-92a4-a8585b62a53c | `mn.counterfactual` 4e2669c3-ad16-48a8-b505-81d23c8911bd | [{"turn":125}] | | |
| 7 | `confirms` | active | 0.75 | `mn.meeting` 8b55ab1d-ecd3-48bc-80b9-4f414ca070c4 | `mn.assumption` AI接商机后进线转线下看的比例提升6~8倍，证明客户不反感AI | [{"turn":28,"quote":"从效果来看，有几个城市的数据已经出来了，就是 ai 比接商机之后转化率提升了六倍"}] | | |
| 8 | `same_as` | active | 0.75 | `mn.question` 网金对贝壳的开户体验、商务体验方案为何与抖音、美团差别如此大，待排查原因 | `mn.question` 贝壳在银行开户体验远差于其他平台（其他家是平台户），如何解决开户困难 | [{"turn":56,"quote":"但是现在有几个卡点就是开户什么的都非常"}] | | |
| 9 | `progresses` | active | 0.60 | `mn.meeting` a2155440-89d2-43fc-89ad-91bfa75f066e | `mn.commitment` 让冯行长与宁波银行、江苏银行对接，安排碰面 | [{"turn":60},{"turn":61}] | | |
| 10 | `reaffirms` | active | 0.60 | `mn.decision` 三方（江苏银行/数据集团/贝壳）先进行需求沟通，双方各自内部整理需求后再谈 | `mn.decision` 好房好人/房贷风控需求由江苏银行先明确痛点与热度定义，贝壳据需求定制方案 | [{"turn":38,"quote":"你们基于你们的业务场景的需求，拿出来以后我们跟贝壳一起进行一下"}] | | |
| 11 | `reaffirms` | active | 0.70 | `mn.decision` 一期资金方案用理房通代分账模式跑通，银行存管暂缓、后续再议 | `mn.decision` 支付结算走理房通对接，理房通会配合对接 | [{"turn":42,"quote":"建议快速的方案是用理房通这边的代分账的模式来去跑通"}] | | |
| 12 | `based_on` | active | 0.70 | `mn.decision` 数据公司股权架构：北京国资投主体，各省国资少量参股约10%，贝壳控股约70%，地方设合资公司 | `mn.decision` 数据公司放体外但贝壳须入股并给资金资源，不做纯外卖 | [{"turn":5,"quote":"各省/市国资少量参股（约 10% 量级，转写存疑）、贝壳控股（约 70%，转写存疑）"}] | | |
| 13 | `reuses` | active | 0.50 | `mn.meeting` 22f0c0c6-154a-47d6-b132-8ef0df2e590c | `mn.judgment` b59f557b-1e33-4886-ac67-9c36864959e8 | [{"turn":15,"quote":"从社会的接受度，或者说从合规的审查度是会更顺一点"}] | | |
| 14 | `based_on` | active | 0.70 | `mn.decision` 项目第一阶段用一个月写剧本：场景化定义要解决的问题（房源评价、资管经理末端行为监控、租物管家看板等），砍掉小差目标 | `mn.decision` 资管经理、租务管家各配一套每日「看清自己」的指标看板，自建而非等集团 | [{"turn":26}] | | |
| 15 | `progresses` | active | 0.70 | `mn.meeting` 13666251-2250-4ec7-bb20-77c312aa5498 | `mn.commitment` 双方业务部门先核对贝壳清单，再将适合高层讨论的议题汇总，为下一次会面做准备 | [{"turn":81},{"turn":90}] | | |
| 16 | `reaffirms` | active | 0.60 | `mn.decision` 苏州政府监管资金模式已在苏州跑通，计划在江苏省内符合条件城市推动复制 | `mn.decision` 推动贝壳正银通模式在江苏落地：江苏银行与政府打通监管资金通道承接贝壳监管资金 | [{"turn":52,"quote":"那只要我这是在苏州的我都可以沉淀到江苏银行"}] | | |
| 17 | `confirms` | proposed | 0.60 | `mn.meeting` b7856393-82b6-4008-a867-16742f66573f | `mn.assumption` 江苏银行有动力率先作为应用方推进三方合作 | [{"turn":57,"quote":"如果咱们真的是三方给一起来面向整个的房地产存量时代综合的解决方案，对我觉得就是"}] | | |
| 18 | `progresses` | active | 0.40 | `mn.meeting` 717d7f2f-48d1-4e30-a8c8-b19d844cd7e2 | `mn.commitment` 下周与对方运营/总部人员到公司继续交流产品对接 | [{"turn":1,"quote":"先把就是咱们 B 端几款现在经纪人用的产品，它一些功能，还有一些使用的情况"}] | | |
| 19 | `resolves` | active | 0.65 | `mn.decision` 保证金机制：不要求商户预付现金，改为从后续佣金分期抵扣或设风险资金池冻结部分结算款 | `mn.question` 平台到底在哪些点上给客户兜底承诺（如到店不加价赔付）尚未确定，需调研客户痛点 | [{"turn":37,"quote":"既保障了平台的服务赔付能力，又降低了商户的现金流压力"}] | | |
| 20 | `progresses` | active | 0.70 | `mn.meeting` eb367d94-b647-4c52-81e6-5c3f294766dd | `mn.commitment` 下周一福州客户董事长带队来访，进一步推进收储/租金现金流测算合作 | [{"turn":2,"quote":"周一不是从海带他们的集团高管带他们带队过来，然后聊下一步我们怎么做他保啊，周一他们过来啊"}] | | |
| 21 | `reaffirms` | active | 0.80 | `mn.decision` 贝壳端10月15号上线第一版（嵌在贝壳找房内），后续继续迭代 | `mn.decision` 一期目标：10月15日前上线在线支付（含下单支付结算） | [{"turn":9,"quote":"现在贝壳找房里面是10月，15号上线第一版"}] | | |
| 22 | `reuses` | active | 0.45 | `mn.meeting` bba03765-d38e-4239-8ddf-d75128e4e36f | `mn.judgment` 93c40321-49a6-46b9-b5d6-5221caf0b48e | [{"turn":3}] | | |
| 23 | `reuses` | active | 0.50 | `mn.meeting` 84e54fc6-f310-4c8a-a692-f971c63dcd4d | `mn.judgment` 4726a0a3-64d2-4071-a491-763b87b755fb | [{"turn":13,"quote":"数据标签指向我们之前约定的那个通过转换器就去通过再去通过 mcp 取数就行了"}] | | |
| 24 | `reuses` | active | 0.75 | `mn.meeting` 817433af-1619-4419-9ee0-ce2bbb36536a | `mn.judgment` 0f56b074-39be-40c5-8eee-0baa3688ba0e | [{"turn":12,"quote":"因为双方都有各自的数据合规诉求，所以说我不可能把数据给你们，然后你们拿去做分析"},{"turn":17}] | | |
| 25 | `re_raises` | active | 0.60 | `mn.meeting` 72302064-c0cc-4f4f-906b-af66f951822a | `mn.question` 托管业务整体收储与运营的完整咨询方案尚未形成，各环节费用、盈利模型、盈亏平衡点均未算清 | [{"turn":18,"quote":"我要做一套完整的我自己会另外提要求，不管多少钱我要得到一种完整的咨询方案"}] | | |
| 26 | `invalidates` | active | 0.75 | `mn.meeting` 1a1760ac-dde3-4484-91f9-a411afe48015 | `mn.counterfactual` 3ad30788-2fd2-4204-bd5f-20ea2bed5ffa | [{"turn":20,"quote":"所以这玩意儿根本经不住查。然后人家说的很直接说这玩意儿我不返"}] | | |
| 27 | `reaffirms` | active | 0.60 | `mn.decision` 租金资金走向若需过财政，优先用理房通支付牌照做收单清算，技术上直接由租户打款到财政非税专户 | `mn.decision` 支付结算走理房通对接，理房通会配合对接 | [{"turn":10,"quote":"财政是也是去支付牌照开的户的，就是如果说因为因为这条路之前我们探讨等于都是走不通嘛"},{"turn":11}] | | |
| 28 | `validates` | proposed | 0.50 | `mn.meeting` 7d6359a5-9c2b-4c89-adb1-3d24559a5601 | `mn.counterfactual` 77161287-98fb-49bd-9b2c-eb327d69702c | [{"turn":2}] | | |
| 29 | `re_raises` | active | 0.50 | `mn.meeting` 3de6a6c8-53b2-47f0-9a3c-34c3ce6a1257 | `mn.question` 贝壳哪些稀缺性唯一性数据类型可供银行溯源利用尚未明确 | [{"turn":31,"quote":"这个题怎么破？这个题怎么破？那个数据源非常的重要。嗯，怎么破？"}] | | |
| 30 | `confirms` | proposed | 0.65 | `mn.meeting` 8a419a13-a252-402e-8ef0-afe15d9d6980 | `mn.assumption` 省里认可的前提是 APP 上有知名头部企业作为供应商 | [{"turn":40,"quote":"住建厅就一条就是我们深度引入了贝壳集团，并且与之深度合作"}] | | |
