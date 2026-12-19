# Scope 历史实验

ADR-008 S1.4 / S5.2 暂停期间保留可复现的对照与回归用例。实验结果不改变正式归属。背景见[阶段复盘](../../../03-architecture/ADR/008-scope-retrospective.md)和[试点记录](../../../03-architecture/ADR/008-pilot-plan.md)。

## 运行

在 `api/` 执行。下列检查无需真实会议、数据库或模型服务。

```bash
npm test
npm run check:scope-experiments
npm run test:scope-experiments
```

日常开发先跑第一条。改动实验、回放脚本或其依赖时再跑后两条。CI 执行全部检查。单独复核一组实验可用 `npm run test:scope-experiments -- scope-memory-search`。

## 代码放在哪里

| 位置 | 职责 |
|---|---|
| [正式模块](../../src/modules/meeting-notes/scope/) | API 和 worker 使用的业务逻辑。保持单向依赖，不导入脚本或实验 |
| [日常回归](../../tests/unit/meeting-notes/) | 正式行为、跨模块约束、共用回放和同时涉及正式逻辑的测试 |
| [历史回放入口](../../scripts/knowledge/meeting-semantic.ts)和[回放支持代码](../../scripts/knowledge/scope/) | 保留原有命令和参数。由[分发脚本](../../scripts/knowledge/meeting-business.ts)按需加载对照实验。实际回放沿用试点的权限与数据边界 |
| 本目录的 `meeting-*.ts` 和 [models/](models/) | 历史策略与只供实验使用的算法。新增离线对照也放在这里 |
| [tests/](tests/) | 只验证历史策略的单元测试。使用虚构样本与替身，重复的记忆实验可复用 [sampleHistory](tests/sample-history.ts) |

2026-12-19 归档时共有 99 个实验脚本、29 个实验算法模块，另有 24 个模块移入回放支持目录。日常 523 个文件、4,831 项测试，实验 43 个文件、632 项测试。按迁移后的文件路径和用例全名核对，两组互不重复，合计保留原有 5,463 项。

若某项策略进入正式流程，将所需实现和对应的行为测试一起移回正式目录。实验样本、运行结果和工作区数据不随代码提交。
