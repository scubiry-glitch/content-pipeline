# 项目状态

**更新**：2026-12-09 · **基准**：`main @ ccdcb074`
> 目标：[WHY.md](WHY.md)（v2.0，已冻结）。本文件只做总览，细节以两份进度文件为准。

## 一句话

底座（内核、outbox、契约测试、`/api/v1`）已到位；"会议 → 账本 → 规划"主链路各段都已建好但尚未被日常使用；租户隔离未开始；仓库里 v1 遗留约占六成，护栏在 main 上是红的。两条线并行：ADR-006 推主链路，ADR-007 做工程收口。

## 进行中的两条线

| 线 | 计划 | 进度 | 当前 | 下一个 |
|---|---|---|---|---|
| 产品主线 | [ADR-006](03-architecture/ADR/006-execution-plan.md) | [进度](03-architecture/ADR/006-execution-progress.md) | Phase 5 | 待用户：P1.9 L2 抽样、P3.4 规划页实际使用、P5.4 连续 3 天 QC 记录；P5.5 旧引擎退役待确认 |
| 工程收口 | [ADR-007](03-architecture/ADR/007-execution-plan.md) | [进度](03-architecture/ADR/007-execution-progress.md) | Phase 1 | ✅ 收口（仅 `scripts/` 17 个运维脚本待逐个确认去留） |
| Phase 2 | 清单已出（[legacy-inventory.md](03-architecture/legacy-inventory.md)，13 组）；等待 G2.2 逐组决定 |
| 租户隔离 | [隔离线](03-architecture/ADR/006-tenancy-track.md) | 同 ADR-006 进度文件 | 未开始 | T1；**第二个真实用户 / 私有部署之前必须完成** |

每完成一个 ADR-007 Phase，回到 ADR-006 推进一个待办 goal。

## 关键指标（WHY 成功标准，2026-12-07 实测）

| 维度 | 现状 | 目标 |
|---|---|---|
| 会后结构化结果可用时间（staged） | 中位 1m 8s | 30 分钟内 ✅ |
| 结论引文命中率（staged） | 中位 88.9% | ≥ 90% |
| 承诺被跟踪到明确状态 | 1.6% | ≥ 80% |
| 跨会议关系 | 2 条 L2，未人工标注 | ≥ 85% 准确率 |
| 每周规划耗时 | 未实际使用 | ≤ 30 分钟 |
| 单篇内容生产时间 | 数天 | < 2 天 |

## 工程健康（2026-12-09）

| 项 | 状态 |
|---|---|
| `tsc --noEmit`（api / webapp） | ✅ 通过 |
| `tests/unit` | ✅ `npm test` 197 文件 / 1458 用例通过 |
| CI | ✅ `ci.yml` 跑 tsc + tests/unit（ADR-007 G0.2；Actions 上的首次结果待 push 后确认） |
| 集成测试 | ✅ 只认 `TEST_DATABASE_URL`，与单元测试分开（ADR-007 G0.3）；Docker 脚本未在有 Docker 的机器上实测 |
| 租户隔离 | ❌ 应用以超级用户连库，RLS 被绕过，70 张表有缺口 |
| 私有数据 | ✅ 不再跟踪（ADR-007 G1.3，5,958 个文件出库，本地保留）；远端历史仍在，是否重写待定 |
| 仓库卫生 | ✅ 备份/压缩包/一次性脚本/浏览器产物已清（ADR-007 G1.4），依赖已瘦身（G1.5）；`scripts/` 17 个运维脚本待逐个确认；旧专家库已并入 `expert-library` 模块（G2.4a，旧表未删）；旧壳 103 个文件冻结、LangGraph 与 12 个死文件已删（G2.3/G2.4）；迁移来源已盘点（G3.1，`database/MIGRATIONS.md`）；统一迁移统一到账本 `kernel_migrations`：核心 `pnpm db:migrate`，模块启动只跑未应用的，旧迁移目录与 v43–v45 死功能已删（G3.2–G3.4） |
| 未认证路由 | ✅ 793 条中 18 条公开（均为登记在案的入口/只读 API），其余需登录（[盘点](03-architecture/route-auth-inventory.md)） |
| 规模 | api 17.2 万行，webapp 14.9 万行；49 个文件超 400 行 |

完整盘点见 [ADR-007 §1](03-architecture/ADR/007-engineering-closure.md#1-上下文2026-12-09-架构盘点基线)。

## 待用户决定

1. ADR-006：staged 是否 / 何时切为默认模式（P1.9）；30 条 L2 关系人工标注。
2. ADR-006：是否实际使用规划页一周并记录用时（P3.4）。
3. ADR-007：复核 `/api/v3` 作为公开只读 API 是否成立（G1.2 已按公开处理）。
4. ADR-007：是否冻结新功能，直到主链路被真实使用。
5. ADR-007：不重写 git 历史（已决定）→ 远端历史含已出库的 wiki 与数据库导出，仓库只对本人开放。

---
*维护：Phase 完成或状态变化时更新。*
