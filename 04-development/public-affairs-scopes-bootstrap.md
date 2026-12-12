# 公共事务线工作区分组建制记录（as-built）

> 2026-12-12 归档。工作区 `95672cbf-88bb-4593-a787-264b898c762f`（公共事务线），
> 参照默认工作区（`61307c1b-f493-45d2-803d-1250ad26c14c`）的 client/project/topic 三轴与层级做法。
> 结构调整均经用户逐步确认后执行；本文如实记录实际执行的 SQL 与决策依据。

## 终态结构（26 组 / 55 绑定）

```
project 轴
├── AI产品 5 → 不动产估值 5 · 旅居 13 · 测评 1
└── 金融合作 8

client 轴
├── 政府 → 贵阳 4
├── 贝壳集团 → 交易线 1 · 公共事务 0 · 惠居 2 · 贝壳广研 1 · 大C 3
├── 贝壳城市（顶级）→ 北京/上海/南京/苏州 0（锚点）· 成都 3 · 沈阳 2 · 贵阳 0
├── 银行 → 江苏银行 3 · 宁波银行 1 · 南京银行 1
└── 智谱 2
```

绑定为 `mn_scope_members` 多对多（scope × meeting）；大C 3 场双挂「旅居」，券包会双挂「交易线」，
江苏银行 3 场双挂「金融合作」，可信数据空间双挂「AI产品+贵阳」，汇聚侧对接会三挂「惠居+广研+沈阳」。

## 用户决策时间线

1. 初版提案（贵阳旅居/房产数据产品/金融合作）→ 修正：房产数据产品改为 **AI产品**，下分估值/旅居/测评；相关方按**政府与贝壳的不同城市**分层。
2. **大C 是贝壳集团的子集** → 挂 client 贝壳集团下（非产品子组）。
3. 城市扫描补组：贝壳沈阳/贝壳成都/贝壳广研（广州研究院，黎颖欣所在）/惠居（转写误作「汇聚」）/宁波银行/南京银行建组；天津小屋（旅居 APP 备案主体）暂建后删；南京（江北新区报告）证据弱，暂缓。
4. **贝壳城市**设中间层（七城锚点，对齐默认区），随后**升为顶级**（与集团平级）。
5. **天津小屋删除**（用户指令）；**交易线 / 公共事务放回贝壳集团**（对齐默认区，0 成员起步）。

## 关键证据（会议原文）

| 组 | 证据 |
|---|---|
| 贝壳沈阳 | 「走沈阳那套模式，在城市跑闭环业务」「沈阳跟贵阳的那个新旅居项目」→ 旅居实为双城项目 |
| 贝壳成都 | 「投诉闭环是成都也闭环」「人跟 AI 长一块的都是成都」「MCS 成都那边可以跟他签」 |
| 贝壳广研 | 「颖欣是咱们广研的产品经理和咱们的研发的两位同学」 |
| 惠居 | 「陈涛是咱们汇聚（实为惠居），咱们苏州的城市总」；会员券包能力通用 |
| 天津小屋（已删） | 「APP 备案主体也是天津小屋」——保留在会议内容里，不再作为分组 |
| 宁波/南京银行 | 「宁波江苏南京这是我们家银行……直接见到董事长拍板了」 |
| 政府=贵阳 | 数据局/住建/大数据集团/文旅局/市政府等关键词全部落在贵阳相关会议 |

## 执行 SQL（按批次，忠实记录）

> 全部通过本机 psql（`/Users/oz/Applications/Postgres.app/Contents/Versions/19/bin/psql -h 127.0.0.1 -p 5432 -U postgres -d author`）执行。
> 批 1 存于 `/tmp/pa-scopes.sql`（重启即失，以下为终版）；批 2–5 为 heredoc 直接执行，`/tmp` 无留存，按会话记录重建。
> 中间失败 3 轮（uuid 列需显式 cast、6 个标题前缀缺日期段、零成员断言误伤父组）均在批 1 终版中修正。

### 批 1：建 13 组 + 44 绑定（单事务）

```sql
-- 公共事务线工作区分组建制（参考默认工作区三轴做法）
\set ON_ERROR_STOP on
BEGIN;

-- 0) 防呆：本工作区不得已有同名 scope
DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM mn_scopes
   WHERE workspace_id = '95672cbf-88bb-4593-a787-264b898c762f'::uuid
     AND name IN ('AI产品','不动产估值','旅居','测评','金融合作','政府','贵阳','贝壳集团','大C','贝壳贵阳','银行','江苏银行','智谱');
  IF n > 0 THEN RAISE EXCEPTION '已存在同名 scope %，拒绝重复建组', n; END IF;
END $$;

-- 1) 建 13 组（父在前，子带 parent_scope_id）
INSERT INTO mn_scopes (id, workspace_id, kind, slug, name, description, parent_scope_id, status) VALUES
  ('6b81ab43-e41a-45ef-94b2-df733d3f9179'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'project', 's-rtsgk', 'AI产品',   'AI 数据产品线总纲（估值/旅居/测评及基础设施：MCP取数、数据采购、可信数据空间）', NULL, 'active'),
  ('df93b71f-7194-4a64-b483-e24bbcb4c986'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'project', 's-58afi', '不动产估值','估价查询、二手成交指数、住建报告等估值类产品', '6b81ab43-e41a-45ef-94b2-df733d3f9179'::uuid, 'active'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'project', 's-x3o5y', '旅居',     '贵阳旅居产品与落地（含大C端上线）', '6b81ab43-e41a-45ef-94b2-df733d3f9179'::uuid, 'active'),
  ('b30bebfa-9a96-4ea1-886f-6b212380361f'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'project', 's-sg619', '测评',     '研究院报告评测标准迁移 B 端问答、评测集建设', '6b81ab43-e41a-45ef-94b2-df733d3f9179'::uuid, 'active'),
  ('22cedf57-9cde-499a-a553-eddd3c3fd334'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'project', 's-51rvt', '金融合作', '银行/资金/分账/结算类对外合作（江苏银行、理房通、省心租等）', NULL, 'active'),
  ('19312897-0c66-4066-bf07-d73047eca3b2'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client',  's-gf9le', '政府',     '政府相关方总纲（按城市分子组）', NULL, 'active'),
  ('e80aa81d-35c7-48c1-b825-b627c2085b22'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client',  's-vyijp', '贵阳',     '贵阳市政府侧：数据局、住建、大数据集团、旅居合作', '19312897-0c66-4066-bf07-d73047eca3b2'::uuid, 'active'),
  ('9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client',  's-agagq', '贝壳集团', '贝壳内部相关方总纲（大C、城市公司等）', NULL, 'active'),
  ('713bb15b-0dad-4233-ac66-0a94c9a481cc'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client',  's-hk01q', '大C',      '贝壳集团大C业务线（旅居大C端上线评审等）', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active'),
  ('137dbdda-74c5-4b26-8a83-28342447b3b6'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client',  's-678cw', '贝壳贵阳', '贝壳贵阳/贵州城市公司（授权合作，会议待自动建议补充）', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active'),
  ('9e91ae01-ff56-4f98-9989-960c2b5da5b4'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client',  's-iwpr0', '银行',     '银行类相关方总纲', NULL, 'active'),
  ('613f710c-cd9c-4169-b3c3-5c93ba0d3f70'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client',  's-z2mnw', '江苏银行', '江苏银行合作（房贷SP分润、反欺诈）', '9e91ae01-ff56-4f98-9989-960c2b5da5b4'::uuid, 'active'),
  ('f65b17d4-59dc-4c1b-b651-3a8473b7d94b'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client',  's-ffxqr', '智谱',     '智谱生态合作（Token采购、股权投资+算力）', NULL, 'active');

-- 2) 绑定：scope ↔ 会议（title 前缀匹配，同前缀多场则全挂；mm 标题均带日期前缀）
INSERT INTO mn_scope_members (scope_id, meeting_id, workspace_id, reason)
SELECT b.scope_id::uuid, a.id::uuid, a.workspace_id, b.reason
FROM (VALUES
  ('6b81ab43-e41a-45ef-94b2-df733d3f9179', '2026-11-12 数据自闭环架构：统一MCP服务取数方案', '基础设施：统一MCP取数'),
  ('6b81ab43-e41a-45ef-94b2-df733d3f9179', '2026-11-18 通过大数据集团去采购，形式上更合规', '数据采购合规路径'),
  ('6b81ab43-e41a-45ef-94b2-df733d3f9179', '可信数据空间提报资料沟通会', '数据要素基础设施'),
  ('6b81ab43-e41a-45ef-94b2-df733d3f9179', '2026-11-17 产品定位重塑', '产品定位'),
  ('6b81ab43-e41a-45ef-94b2-df733d3f9179', '2026-10-22 在外面优化迭代差不多了，一次性过', '数据源接入演示'),
  ('df93b71f-7194-4a64-b483-e24bbcb4c986', '房产数据产品V1评审会', '估值产品V1评审'),
  ('df93b71f-7194-4a64-b483-e24bbcb4c986', '2026-08-04 二手成交指数', '二手成交指数定义'),
  ('df93b71f-7194-4a64-b483-e24bbcb4c986', '2026-08-10 可解释是核心的价值', '估值可解释性'),
  ('df93b71f-7194-4a64-b483-e24bbcb4c986', '2026-10-19 首个落地场景：估价查询小产品', '估价查询落地'),
  ('df93b71f-7194-4a64-b483-e24bbcb4c986', '2026-12-11 住建报告出具模式与数据补齐安排', '住建估值报告'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '赵一濛 贵州旅居落地推进会', '旅居落地'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '贵阳旅居例会', '旅居例会'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '贵阳旅居项目例会', '旅居例会'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '贵阳旅居项目进展对齐', '旅居进展对齐'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '旅居业务推进方案研讨', '旅居方案'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '20261126-100013-贵阳旅居产品内容规划与一月上线讨论', '旅居上线规划'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '2026-11-25 全国旅居产业的第一个样板城市', '样板城市'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '2026-11-25 缺的是承接与15天以上', '旅居承接'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '2026-12-08 入驻城市维度固定贵阳与预约规则梳理', '预约规则'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '2026-12-11 贵阳旅居大C上线评审与合规要求', '大C上线'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', '2026-12-04 大C评审演示方案', '大C评审'),
  ('8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b', 'a80e110b0641cb29-20261204', '大C评审沟通'),
  ('b30bebfa-9a96-4ea1-886f-6b212380361f', '2026-12-11 报告评测八项决议', '评测标准与评测集'),
  ('22cedf57-9cde-499a-a553-eddd3c3fd334', '2026-09-09 用理房通这边的代分账的模式', '理房通代分账'),
  ('22cedf57-9cde-499a-a553-eddd3c3fd334', '2026-09-30 国企项目口径与按贡献分佣激励', '国企分佣'),
  ('22cedf57-9cde-499a-a553-eddd3c3fd334', '2026-10-21 省心租资金确权与收入确认路径梳理', '省心租资金'),
  ('22cedf57-9cde-499a-a553-eddd3c3fd334', '2026-10-23 江苏银行合作方案与房贷SP分润评估', '江苏银行合作'),
  ('22cedf57-9cde-499a-a553-eddd3c3fd334', '2026-10-26 明年双线方向：产品扩量与反欺诈探索', '反欺诈双线'),
  ('22cedf57-9cde-499a-a553-eddd3c3fd334', '2026-11-06 我是不是拿来可以做灵活的调剂', '资金调剂'),
  ('22cedf57-9cde-499a-a553-eddd3c3fd334', '2026-11-06 系统是处于一个什么阶段与委托运营', '委托运营'),
  ('22cedf57-9cde-499a-a553-eddd3c3fd334', '2026-11-23 以月度为单位，30天提价期结算与三天之后他再退', '提价期结算'),
  ('e80aa81d-35c7-48c1-b825-b627c2085b22', '贵阳数据局', '数据局对接'),
  ('e80aa81d-35c7-48c1-b825-b627c2085b22', '可信数据空间提报资料沟通会', '数据要素提报'),
  ('e80aa81d-35c7-48c1-b825-b627c2085b22', '3110ce6007604549-20261104', '政府拜访'),
  ('e80aa81d-35c7-48c1-b825-b627c2085b22', 'b2a99422d1d9be82-20261022', '政府关系'),
  ('713bb15b-0dad-4233-ac66-0a94c9a481cc', '2026-12-11 贵阳旅居大C上线评审与合规要求', '大C上线'),
  ('713bb15b-0dad-4233-ac66-0a94c9a481cc', '2026-12-04 大C评审演示方案', '大C评审'),
  ('713bb15b-0dad-4233-ac66-0a94c9a481cc', 'a80e110b0641cb29-20261204', '大C评审沟通'),
  ('613f710c-cd9c-4169-b3c3-5c93ba0d3f70', '2026-10-23 江苏银行合作方案与房贷SP分润评估', '合作方案'),
  ('613f710c-cd9c-4169-b3c3-5c93ba0d3f70', '2026-10-26 明年双线方向：产品扩量与反欺诈探索', '反欺诈'),
  ('613f710c-cd9c-4169-b3c3-5c93ba0d3f70', '442c51d61f799523-20261010', '银行产品演示'),
  ('f65b17d4-59dc-4c1b-b651-3a8473b7d94b', '2026-09-21 股权投资+算力+token一揽子合作', '一揽子合作'),
  ('f65b17d4-59dc-4c1b-b651-3a8473b7d94b', '音频转写：贝壳 Token 采购·智谱生态沟通', 'Token采购')
) AS b(scope_id, prefix, reason)
JOIN assets a ON a.workspace_id = '95672cbf-88bb-4593-a787-264b898c762f'::uuid
             AND a.type IN ('meeting_minutes','file')
             AND a.title LIKE b.prefix || '%'
WHERE NOT EXISTS (
  SELECT 1 FROM mn_scope_members m
   WHERE m.scope_id = b.scope_id::uuid AND m.meeting_id = a.id::uuid);

-- 3) 断言（零成员检查豁免结构锚点父组）
DO $$
DECLARE n int; total int;
BEGIN
  SELECT count(*) INTO n FROM mn_scopes s
   WHERE s.workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid
     AND s.name NOT IN ('贝壳贵阳','政府','贝壳集团','银行')
     AND NOT EXISTS (SELECT 1 FROM mn_scope_members m WHERE m.scope_id = s.id);
  IF n > 0 THEN RAISE EXCEPTION '% 个 scope 零成员，检查绑定前缀', n; END IF;
  SELECT count(*) INTO total FROM mn_scope_members
   WHERE workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid;
  IF total < 40 OR total > 60 THEN RAISE EXCEPTION '绑定总数 % 超出预期区间', total; END IF;
END $$;

COMMIT;
```

结果：`INSERT 0 13` / `INSERT 0 44`。绕过了 `scopeService.bindMeeting`，dirty 副作用缺失。

### 批 2：补 dirty（等价 bindMeeting 副作用，UPDATE 9）

```sql
UPDATE mn_scopes s SET dirty_at = NOW(), dirty_reason = 'bulk-bind via pa-scopes.sql (44 members)'
FROM (SELECT scope_id, count(*) AS n FROM mn_scope_members
      WHERE workspace_id='95672cbf-88bb-4593-a787-264b898c762f' GROUP BY 1) m
WHERE s.id = m.scope_id AND s.dirty_at IS NULL;
```

### 批 3：城市扫描补组（7 组 + 12 绑定 + dirty）

```sql
BEGIN;
-- 建 7 组：贝壳集团 5 子 + 银行 2 子
INSERT INTO mn_scopes (id, workspace_id, kind, slug, name, description, parent_scope_id, status) VALUES
  ('ec0a8f23-7253-4eeb-8fdf-2a9dc75774e6'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-sws74', '贝壳沈阳', '沈阳旅居样板城市/模式来源（旅居为贵阳+沈阳双城项目）', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active'),
  ('5a9bb063-5ec2-4588-afec-7168c1fb2cf7'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-3hbwn', '天津小屋', '贝壳关联公司，旅居 APP 备案主体（大C上线合规关键）', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active'),
  ('bfb825b7-f0a4-4370-a4dc-18aa106e19c9'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-uhdad', '贝壳广研', '贝壳广州研究院（黎颖欣所在旅居产品研发团队）', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active'),
  ('7c7b5eaa-cfdd-421a-a2d2-14c6b0679f6d'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-gnw6c', '贝壳成都', '成都客服/签约支撑团队（投诉闭环、人+AI作业、MCS签约）', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active'),
  ('abc3de2f-aa42-4905-8c02-e4631eeead0c'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-reia9', '惠居', '贝壳惠居平台（苏州城市总陈涛对接，会员券包能力通用）', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active'),
  ('4790f682-5fbe-4b42-baa1-7b65073ae439'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-0evho', '宁波银行', '宁波银行合作（「我们家银行」之一）', '9e91ae01-ff56-4f98-9989-960c2b5da5b4'::uuid, 'active'),
  ('0d69d24e-4a05-43f0-b7cd-f0e3463b86b5'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-ham0n', '南京银行', '南京银行合作（「我们家银行」之一）', '9e91ae01-ff56-4f98-9989-960c2b5da5b4'::uuid, 'active');

-- 旅居描述更新为双城
UPDATE mn_scopes SET description = '贵阳+沈阳双城旅居产品与落地（含大C端上线）'
 WHERE id='8c3a4d5d-1ec8-4b31-9be5-e922f0bfa62b'::uuid AND workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid;

-- 绑定 12 条（title 前缀匹配，只插不存在）
INSERT INTO mn_scope_members (scope_id, meeting_id, workspace_id, reason)
SELECT b.scope_id::uuid, a.id::uuid, a.workspace_id, b.reason
FROM (VALUES
  ('ec0a8f23-7253-4eeb-8fdf-2a9dc75774e6', '旅居业务推进方案研讨', '沈阳模式/闭环参照'),
  ('ec0a8f23-7253-4eeb-8fdf-2a9dc75774e6', '2026-09-29 汇聚侧对接规划', '沈阳+贵阳新旅居项目'),
  ('5a9bb063-5ec2-4588-afec-7168c1fb2cf7', '2026-12-11 贵阳旅居大C上线评审与合规要求', 'APP备案主体'),
  ('5a9bb063-5ec2-4588-afec-7168c1fb2cf7', 'a80e110b0641cb29-20261204', '主体经营范围确认'),
  ('bfb825b7-f0a4-4370-a4dc-18aa106e19c9', '2026-09-29 汇聚侧对接规划', '广研产品研发对接'),
  ('7c7b5eaa-cfdd-421a-a2d2-14c6b0679f6d', '赵一濛 贵州旅居落地推进会', '成都投诉闭环'),
  ('7c7b5eaa-cfdd-421a-a2d2-14c6b0679f6d', '贵阳旅居例会', '成都客服支撑'),
  ('7c7b5eaa-cfdd-421a-a2d2-14c6b0679f6d', '2026-10-21 省心租资金确权与收入确认路径梳理', 'MCS成都签约'),
  ('abc3de2f-aa42-4905-8c02-e4631eeead0c', '2026-09-29 汇聚侧对接规划', '惠居侧对接'),
  ('abc3de2f-aa42-4905-8c02-e4631eeead0c', '2026-09-29 贝壳券包会员推广版上线排期与双方对接规划', '会员券包能力通用'),
  ('4790f682-5fbe-4b42-baa1-7b65073ae439', '2026-09-21 股权投资+算力+token一揽子合作', '合作银行'),
  ('0d69d24e-4a05-43f0-b7cd-f0e3463b86b5', '2026-09-21 股权投资+算力+token一揽子合作', '合作银行')
) AS b(scope_id, prefix, reason)
JOIN assets a ON a.workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid
             AND a.type IN ('meeting_minutes','file')
             AND a.title LIKE b.prefix || '%'
WHERE NOT EXISTS (SELECT 1 FROM mn_scope_members m
                   WHERE m.scope_id = b.scope_id::uuid AND m.meeting_id = a.id::uuid);

-- dirty：7 新组 + 贝壳集团/银行父组（UPDATE 9）
UPDATE mn_scopes s SET dirty_at = NOW(), dirty_reason = 'city-scan supplement (12 bindings, 7 scopes)'
WHERE s.workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid
  AND (s.id IN ('ec0a8f23-7253-4eeb-8fdf-2a9dc75774e6','5a9bb063-5ec2-4588-afec-7168c1fb2cf7',
                'bfb825b7-f0a4-4370-a4dc-18aa106e19c9','7c7b5eaa-cfdd-421a-a2d2-14c6b0679f6d',
                'abc3de2f-aa42-4905-8c02-e4631eeead0c','4790f682-5fbe-4b42-baa1-7b65073ae439',
                '0d69d24e-4a05-43f0-b7cd-f0e3463b86b5')
    OR s.id IN ('9b52f6bd-6c4f-4d9c-a449-8154714185e3','9e91ae01-ff56-4f98-9989-960c2b5da5b4'));

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM mn_scopes WHERE workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid
    AND name IN ('贝壳沈阳','天津小屋','贝壳广研','贝壳成都','惠居','宁波银行','南京银行')
    AND NOT EXISTS (SELECT 1 FROM mn_scope_members m WHERE m.scope_id = mn_scopes.id);
  IF n > 0 THEN RAISE EXCEPTION '% 个新组零成员', n; END IF;
END $$;
COMMIT;
```

结果：`INSERT 0 7` / `UPDATE 1`（旅居描述）/ `INSERT 0 12` / `UPDATE 9`。

### 批 4：加「贝壳城市」中间层（5 组 + 3 组重挂 + dirty）

```sql
BEGIN;
-- 贝壳城市层 + 预建 4 个主要城市锚点（名单对齐默认区七城）
INSERT INTO mn_scopes (id, workspace_id, kind, slug, name, description, parent_scope_id, status) VALUES
  ('f56dfef4-77aa-426e-84ef-87a146c28afb'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-ftvec', '贝壳城市', '贝壳城市公司层（主要城市锚点，会议随证据挂入）', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active'),
  ('bc3382dd-49f5-49e8-a4bb-1660a1d8751d'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-pkft9', '贝壳北京', '贝壳北京城市公司', 'f56dfef4-77aa-426e-84ef-87a146c28afb'::uuid, 'active'),
  ('05de9146-3887-4fc9-97ea-c5c76829323e'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-d9bhh', '贝壳上海', '贝壳上海城市公司', 'f56dfef4-77aa-426e-84ef-87a146c28afb'::uuid, 'active'),
  ('74749f3d-b9ca-4ebb-a2b7-a2896c779205'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-c70le', '贝壳南京', '贝壳南京城市公司', 'f56dfef4-77aa-426e-84ef-87a146c28afb'::uuid, 'active'),
  ('e611c2c1-9a76-4fe0-8c96-2f2ec540e770'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-kglb7', '贝壳苏州', '贝壳苏州城市公司', 'f56dfef4-77aa-426e-84ef-87a146c28afb'::uuid, 'active');

-- 已有城市组重挂
UPDATE mn_scopes SET parent_scope_id = 'f56dfef4-77aa-426e-84ef-87a146c28afb'::uuid
 WHERE workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid
   AND name IN ('贝壳贵阳','贝壳沈阳','贝壳成都');

UPDATE mn_scopes SET dirty_at = NOW(), dirty_reason = 'added 贝壳城市 layer, cities re-parented'
 WHERE workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid
   AND id IN ('f56dfef4-77aa-426e-84ef-87a146c28afb','9b52f6bd-6c4f-4d9c-a449-8154714185e3');
COMMIT;
```

结果：`INSERT 0 5` / `UPDATE 3` / `UPDATE 2`。

### 批 5：贝壳城市升顶级 · 删天津小屋 · 交易线/公共事务回集团

```sql
BEGIN;
-- 贝壳城市 → 顶级
UPDATE mn_scopes SET parent_scope_id = NULL, dirty_at = NOW(), dirty_reason = 're-parented to top-level'
 WHERE id='f56dfef4-77aa-426e-84ef-87a146c28afb'::uuid AND workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid;

-- 删除 天津小屋（用户指令；连带 2 条成员绑定）
DELETE FROM mn_scope_members WHERE scope_id='5a9bb063-5ec2-4588-afec-7168c1fb2cf7'::uuid;
DELETE FROM mn_scopes WHERE id='5a9bb063-5ec2-4588-afec-7168c1fb2cf7'::uuid
  AND workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid;

-- 贝壳集团下补 交易线 / 公共事务（对齐默认区，0 成员起步）
INSERT INTO mn_scopes (id, workspace_id, kind, slug, name, description, parent_scope_id, status) VALUES
  ('a6dca882-6227-401d-a89c-ee7b3f335050'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-wh5r6', '交易线', '贝壳交易线（交易中心资源与合作界面）', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active'),
  ('2fd199d4-9d03-43f4-bc7f-7ac0c53edc26'::uuid, '95672cbf-88bb-4593-a787-264b898c762f'::uuid, 'client', 's-7v8io', '公共事务', '贝壳集团公共事务条线', '9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid, 'active');

UPDATE mn_scopes SET dirty_at = NOW(), dirty_reason = 'added 交易线/公共事务, removed 天津小屋'
 WHERE id='9b52f6bd-6c4f-4d9c-a449-8154714185e3'::uuid AND workspace_id='95672cbf-88bb-4593-a787-264b898c762f'::uuid;
COMMIT;
```

结果：`UPDATE 1` / `DELETE 2` / `DELETE 1` / `INSERT 0 2` / `UPDATE 1`。

## 工程注意事项（给后续类似操作）

- `mn_scopes.name` 无唯一约束，防呆靠事务内 DO 块查重；slug 按 `s-xxxxx` 约定（默认区同款）。
- `assets.id` 是 varchar、`mn_scope_members.meeting_id` 是 uuid——跨表 JOIN/INSERT 必须显式 `::uuid` cast。
- 会议资产标题两种风格：飞书纪要带日期前缀（`2026-12-11 …`），上传文件带 hash 前缀（`a80e110b0641cb29-…`）；前缀匹配要含完整前缀段。
- 本工作区另有 `asset_` 前缀资产（2026-03 导入的贝壳研究院行业报告，`report` 类型），非会议，不参与 `mn_scope_members`（uuid 约束天然隔离）。
- 直接 SQL 插入 `mn_scope_members` 会绕过 `scopeService.bindMeeting` 的 `markDirty` 副作用——批量操作后必须手工补 dirty（批 2/3/4/5 均已补）。

## 遗留

- 空组（交易线/公共事务/贝壳贵阳/四城锚点）等 `mn_scope_suggestions` 自动建议填充；
- 未归组会议 8 场（券包已挂惠居后余：存量价值分享、租房平台分享、4 场杂快速会等）逐场由建议确认；
- 南京（江北新区）证据弱，暂缓建组。
