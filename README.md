# 超级个体的知识管理与工作规划系统

为高净值、高精力的超级个体打造的"第二大脑 + 参谋部"：会议和知识自动沉淀为可追溯的关系网，用来跟踪承诺、检验判断、规划工作和产出内容。目标与成功标准见 [WHY.md](WHY.md)。

> v1"内容生产流水线"的说明已归档到 [07-archive/README-v1.md](07-archive/README-v1.md)。

## 核心链路

```
会议 / 文档 → 会议理解（议题 · 人物 · 知识） → 执行账本（承诺 · 决策 · 风险） → 每日焦点与工作规划
                     ↘ 知识库与领域图谱（实体 · 事实 · 故事线） ↗
```

每个结论可追溯到原话或来源；对外发送经保密分级与外发门禁。

## 模块

| 模块 | 目录 | 说明 |
|---|---|---|
| 内核 | `api/src/kernel/` | 工作区隔离、事件 outbox、ViewMeta 契约、wiki 原子写、外发门禁 |
| 会议分析 | `api/src/modules/meeting-notes/` | 分层生成（staged），一库多视图，跨会议纵向关系 |
| 知识库 | `api/src/modules/content-library/` | 实体 / 事实 / 信念，故事线，因果，检索，7 维质检 |
| 决策驾驶舱 | `api/src/modules/ceo/` | 6 个房间 + 每日焦点 / 每周复盘 + 飞书推送 |
| 专家顾问 | `api/src/modules/expert-library/` | 认知数字孪生、辩论、应用策略 |
| 内容生产 | `api/src/routes/production.ts` 等 | 选题 → 研究 → 写作 → 蓝军评审 → 人工确认（v1 遗留，待 ADR-007 决定去留） |

## 快速开始

```bash
pnpm install
cp api/.env.example api/.env      # 填 LLM key 和数据库连接
cd api && pnpm dev                # API，默认 http://localhost:3006
cd webapp && pnpm dev             # http://localhost:5173
cd api && pnpm run worker:mn      # 会议分析 worker（另开终端）
```

初始化数据库：`cd api && pnpm db:init`（执行全量迁移；之后启动默认只跑模块幂等迁移）。

## 测试与检查

```bash
cd api && npx tsc --noEmit && npm test                           # 单元测试，不需要数据库
cd webapp && npx tsc --noEmit -p tsconfig.app.json
```

## 文档

- [04-development/testing.md](04-development/testing.md)：测试分层与如何起测试库

- [Agents.md](Agents.md)：协作指南（结构、命令、规则）
- [PROJECT_STATUS.md](PROJECT_STATUS.md)：当前状态
- `03-architecture/ADR/`：架构决策与执行进度
- [DEPLOY.md](DEPLOY.md)：部署

## 注意

- 多租户隔离尚未生效，目前只有一个真实用户。隔离线完成前不接入第二个用户、不交付私有部署。
- 运行期数据（`data/content-wiki`、`uploads/`）不得提交到 git。
