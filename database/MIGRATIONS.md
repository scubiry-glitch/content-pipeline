# 迁移来源盘点（ADR-007 G3.1）

> 2026-12-10 盘点。本文件只记录**现状**，不改任何东西；统一 runner 见 G3.2，模块迁移纳入账本见 G3.3，删旧目录见 G3.4。
> 数字由 `api/tests/unit/db/migrations-inventory.test.ts` 对照文件系统校验，改了目录要同步改这里。

## 一句话结论

**没有统一 runner。** 8 个来源里只有 3 个每次启动自动跑（都是靠 `IF NOT EXISTS` 幂等重跑），公共迁移目录 59 个文件里 **51 个没有任何代码执行**，只能靠人手 `psql`。库里有一张 `migrations(version, applied_at)` 表，只被 001–007 这 8 个文件自己写，现在只有 1 行。

## 8 个来源

| # | 来源 | 文件数 | 什么时候跑 | 谁执行 | 账本 | 幂等 | 编号冲突 |
|---|---|---|---|---|---|---|---|
| 1 | `api/src/db/connection.ts` `setupMVPSchema()` | 0（约 1440 行内联 DDL，43 张表） | 每次启动，`DB_AUTO_MIGRATE=true` 时经 `initDatabase()` | 代码 | 无 | 是（`CREATE TABLE IF NOT EXISTS` + `ADD COLUMN IF NOT EXISTS` 补列） | — |
| 2 | `api/src/db/migrations/` | 59 | **大部分从不自动跑**。被代码引用的 12 个：026 `taxonomyService.ts`、029/031 `connection.ts`、036 `auth/audit.ts`、048/049 `ensureCeoSchema.ts`、050 `ensureRegistrySchema.ts`、052 `scripts/install-research-products.ts`、006/007 `scripts/run-migration*.ts`、047 是 meeting-notes 同名文件的副本。其余 47 个靠手工 | 人 / 零散代码 | 001–007 自写 `migrations` 表（现 1 行） | 48 个含 `IF NOT EXISTS`；11 个不含；28 个含 `DROP` / `DELETE`（数据迁移，重跑有风险） | **有**：003、004、005、006、007 各两个（`NNN-vX.Y-*.sql` 与 `NN_add_*.sql` 两套编号混用）；043 两个；014、015 缺号 |
| 3 | `api/src/modules/meeting-notes/migrations/` | 49 | 每次启动，`ensureMeetingNotesSchema()`（`server.ts`） | 代码 | 无 | 是（头注释声明；启动全量重跑） | 021 两个（`021-mn-runs-axis-ceo` / `021-runs-axis-ceo-g`） |
| 4 | `api/src/modules/content-library/migrations/` | 32 | 每次启动，`ensureKnowledgeSchema()`（`server.ts`） | 代码 | 无 | 是 | 027、028 各两个 |
| 5 | `api/src/modules/ceo/migrations/` | 19（另有 `seeds/demo.sql` 1 个） | 每次启动，`ensureCeoSchema()`（`server.ts`）；运行时镜像目录也打包 | 代码 | 无 | 是 | 无 |
| 6 | `api/src/modules/expert-library/migrations/` | 4 | **没有 runner**（`ensure*Schema` 里没有它） | 人 | 无 | 是 | 002 两个 |
| 7 | `api/src/services/assets-ai/{schema,deepAnalysisSchema}.sql` | 2 | `pnpm db:migrate:v6.2`（`scripts/migrate-v6.2-assets-ai.ts`）手工 | 脚本 | 无 | 是 | — |
| 8 | 仓库根与 `database/`：`schema.sql`、`database/author_schema.sql`、`database/init/01-init.sql`、`database/migrations/langgraph-checkpoints.sql`、`api/src/db/experts.sql`、`api/src/db/experts-v2.sql`、`scripts/rebind-scopes.sql`、`api/scripts/knowledge/{lineage-preflight,lineage-rollback}.sql` | 9 | 无代码引用。`schema.sql` / `01-init.sql` 是 v1 时期的初始化脚本（4 + 9 张表，部分 `IF NOT EXISTS`）；`author_schema.sql` 是 2 行空壳；`langgraph-checkpoints.sql` 对应的包 G2.4 已删；`experts*.sql` 是旧专家库建表（表还在用，见 G2.4a）；其余 3 个是一次性运维脚本 | 人 | 无 | 部分 | — |

> `api/migrations/`（11 个 `.sql` / `.mjs`）是 v3–v5 的**数据**迁移脚本（拆概念、挪目录），不建表，不在本账本范围；G3.4 时随旧目录一起处置。

## 编号冲突汇总（跨目录）

模块目录各自从 001 起编号，和 `db/migrations` 的 001–053 三套数字重叠。G3.3 给模块加命名空间前缀（`mn_021`、`cl_027`、`ceo_001`）后，剩下要处理的只有 `db/migrations` 内部的 6 组重号：建议按文件名排序后的实际执行顺序取 `{NNN}-{slug}` 做主键，不再依赖纯数字。

## 幂等性

- 来源 1、3、4、5、6、7 可以随时重跑。
- 来源 2 里 28 个带 `DROP` / `DELETE` / `UPDATE` 的数据迁移重跑**不安全**——这是现在没有 runner 却也没出事的原因（没人敢自动跑），也是 G3.2 账本表必须带 checksum 的原因。
- 来源 8 不该再被执行；`langgraph-checkpoints.sql` 已无对应代码。

## 本地库状态（2026-12-10，`author`）

225 张表。`migrations` 表 1 行（`v4.0-compliance`，2026-03-23）。抽查：052 `workspace_research*`、053 `research_delivery_roles`、`l3_views` 对应的表**不存在**——本地库落后于 `db/migrations`，统一 runner 上线时第一批要补。

## 对后面三个 goal 的影响

- **G3.2**：账本表 `kernel_migrations` 可以直接建；现有 `migrations` 表只有 1 行且无 checksum，并入后删掉。runner 必须先跑来源 2 里那 28 个带破坏性语句的文件之前，逐个确认本地库状态。
- **G3.3**：三个 `ensure*Schema` 改成调 runner 后，启动不再全量重跑；模块目录的重号文件靠命名空间 version 区分。
- **G3.4**：可删候选 = 来源 8 全部 9 个文件 + `api/migrations/` 11 个 + 被账本覆盖后重复的 `db/migrations/047`、`031`（与 `setupAuthSchema` 重复）。
