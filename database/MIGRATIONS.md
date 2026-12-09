# 迁移来源盘点（ADR-007 G3.1）

> 2026-12-10 盘点；同日 G3.2 复核修正了几处数字（见文末「勘误」）并上线统一 runner。模块迁移纳入账本见 G3.3，删旧目录见 G3.4。
> 数字由 `api/tests/unit/db/migrations-inventory.test.ts` 对照文件系统校验，改了目录要同步改这里。

## 一句话结论

**G3.2 之前没有统一 runner。** 8 个来源里只有 3 个每次启动自动跑（都是靠 `IF NOT EXISTS` 幂等重跑）。公共迁移目录 G3.1 时 59 个文件，**只有 4 个被代码读取执行**（048/049/050 启动时、052 手工脚本），另有 6 个的 DDL 被抄进了 TS 内联（026/029/031/036、006_add/007_add），其余 49 个只能靠人手 `psql`。库里有一张 `migrations(version, applied_at)` 表，只被 001–007 这 8 个文件自己写，现在只有 1 行。G3.2 起由 `pnpm db:migrate` 管这个目录，见下文「统一 runner」。

## 8 个来源

| # | 来源 | 文件数 | 什么时候跑 | 谁执行 | 账本 | 幂等 | 编号冲突 |
|---|---|---|---|---|---|---|---|
| 1 | `api/src/db/connection.ts` `setupMVPSchema()` | 0（约 1440 行内联 DDL，43 张表） | 每次启动，`DB_AUTO_MIGRATE=true` 时经 `initDatabase()` | 代码 | 无 | 是（`CREATE TABLE IF NOT EXISTS` + `ADD COLUMN IF NOT EXISTS` 补列） | — |
| 2 | `api/src/db/migrations/` | 60 | G3.2 起 `pnpm db:migrate`（手工，未接启动）。此前：读文件执行的只有 048/049（`ensureCeoSchema.ts`，启动）、050（`ensureRegistrySchema.ts`，启动）、052（`scripts/install-research-products.ts`，手工）；026/029/031/036 与 006_add/007_add 是把 DDL 抄进 TS 内联，不读文件；047 与 meeting-notes 的 046 内容相同，无代码引用 | runner + 人 | `kernel_migrations`（054）；旧 `migrations` 表 1 行 | 48 个含 `IF NOT EXISTS`；11 个不含；36 个含 `DROP` / `DELETE`（含 `UPDATE` 共 40 个），重跑有风险 | **有**：003、006 各三个，004、005、007 各两个（`NNN-vX.Y-*.sql` 与 `NN_add_*.sql` 两套编号混用）；043 两个；014、015 缺号 |
| 3 | `api/src/modules/meeting-notes/migrations/` | 49 | 启动时 `ensureMeetingNotesSchema()` 按清单跑 47 个（两个 021 故意不跑）；G3.3 起只跑未登记/改过的 | 代码 | `kernel_migrations`，`mn/<文件名>` | 是（头注释声明；启动全量重跑） | 021 两个（`021-mn-runs-axis-ceo` / `021-runs-axis-ceo-g`） |
| 4 | `api/src/modules/content-library/migrations/` | 32 | 启动时 `ensureKnowledgeSchema()` 按清单跑 **15 个**（010–023、031）+ 核心 050；001–009、024–030 共 17 个从不在清单里（G3.1 误写为全跑）；G3.3 起只跑未登记/改过的 | 代码 | `kernel_migrations`，`cl/<文件名>` | 是 | 027、028 各两个 |
| 5 | `api/src/modules/ceo/migrations/` | 19（另有 `seeds/demo.sql` 1 个） | 启动时 `ensureCeoSchema()` 跑 19 个 + 核心 048/049（夹在 018 与 019 之间）；G3.3 起只跑未登记/改过的 | 代码 | `kernel_migrations`，`ceo/<文件名>` | 是 | 无 |
| 6 | `api/src/modules/expert-library/migrations/` | 4 | **没有 runner**（`ensure*Schema` 里没有它） | 人 | 无 | 是 | 002 两个 |
| 7 | `api/src/services/assets-ai/{schema,deepAnalysisSchema}.sql` | 2 | `pnpm db:migrate:v6.2`（`scripts/migrate-v6.2-assets-ai.ts`）手工 | 脚本 | 无 | 是 | — |
| 8 | 仓库根与 `database/`：`schema.sql`、`database/author_schema.sql`、`database/init/01-init.sql`、`database/migrations/langgraph-checkpoints.sql`、`api/src/db/experts.sql`、`api/src/db/experts-v2.sql`、`scripts/rebind-scopes.sql`、`api/scripts/knowledge/{lineage-preflight,lineage-rollback}.sql` | 9 | 无代码引用。`schema.sql` / `01-init.sql` 是 v1 时期的初始化脚本（4 + 9 张表，部分 `IF NOT EXISTS`）；`author_schema.sql` 是 2 行空壳；`langgraph-checkpoints.sql` 对应的包 G2.4 已删；`experts*.sql` 是旧专家库建表（表还在用，见 G2.4a）；其余 3 个是一次性运维脚本 | 人 | 无 | 部分 | — |

> `api/migrations/`（11 个 `.sql` / `.mjs`）是 v3–v5 的**数据**迁移脚本（拆概念、挪目录），不建表，不在本账本范围；G3.4 时随旧目录一起处置。

## 编号冲突汇总（跨目录）

模块目录各自从 001 起编号，和 `db/migrations` 的 001–053 三套数字重叠。G3.3 给模块加命名空间前缀（`mn_021`、`cl_027`、`ceo_001`）后，剩下要处理的只有 `db/migrations` 内部的 6 组重号：建议按文件名排序后的实际执行顺序取 `{NNN}-{slug}` 做主键，不再依赖纯数字。

## 幂等性

- 来源 1、3、4、5、6、7 可以随时重跑。
- 来源 2 里 40 个带 `DROP` / `DELETE` / `UPDATE` 的迁移重跑**不安全**——这是现在没有 runner 却也没出事的原因（没人敢自动跑），也是 G3.2 账本表必须带 checksum 的原因。
- 来源 8 不该再被执行；`langgraph-checkpoints.sql` 已无对应代码。

## 本地库状态（2026-12-10，`author`，G3.2 探测后）

210 张基表（加视图 225）。`pnpm db:migrate probe` 逐文件探测它建的表/列/索引/视图/函数/触发器是否在库里：

| 结果 | 数 | 处置 |
|---|---|---|
| 已应用（对象全在） | 32 | baseline 登记 |
| 看不出（`DO` 块里动态 SQL：032–044 多租户那批、053 角色授权） | 9 | 按语义逐个核对后 `--force` 登记：141 张表有 `workspace_id`、123 张 NOT NULL；038 点名的 32 张表都已无默认值；120 张表开 RLS、107 条 `ws_isolation`；`auth_audit_log_event_check` 含 meeting 事件；`research_app` 角色在且有 12 张表授权；`default` 工作区 `is_shared=false` |
| 054 账本自身 | 1 | baseline 登记 |
| 部分（缺索引或个别列） | 13 | **未登记、未执行**，作为历史缺口 |
| 未应用（表都不存在） | 5 | **未登记、未执行**，作为历史缺口 |

18 个历史缺口：001、002、003-v4.1、003_add、004-v4.2、004_add、005-v4.3、005_add、006-v4.4、006_add、007-v4.5、009、010、013、020、021、022、025。几乎全是 v3/v4 时期的功能（预测、Copilot、多语言、Stage3 批注、RSS AI 分析）。其中 `v42-stage3` / `v43-prediction` / `v44-copilot` / `v45-i18n` 四组路由仍在 `server.ts` 注册，但对应的表在库里从未存在——调用会报错，属于死功能，另行处理。

> G3.1 当时写"052、053、`l3_views` 的表不存在"是查错了表名，实际都已应用。

## 统一 runner（G3.2）

`api/src/db/migrate.ts` + `pnpm db:migrate <命令>`：

- `status`（默认，只读）：已登记 / 待执行 / 历史缺口 / 账本有目录无。
- `probe`（只读）：对未登记文件做上面的探测。
- `baseline [--force v1,v2]`：登记"已应用"的和点名的，**不执行**。
- `apply`：只执行排在账本最后一条之后的新文件，每个文件一个事务、`pg_advisory_lock` 防并发。账本为空时拒绝（防止把历史迁移全部重跑）；已登记文件校验和变了就拒绝；排在前面没登记的（历史缺口）只报告不执行。

规则：version = 文件名去 `.sql`（重号文件不改名）；新文件从 055 起；新文件里不写 `BEGIN`/`COMMIT`；已应用的文件不改，改就新开一个。

## 对后面三个 goal 的影响

- **G3.2**：已完成，见上。旧 `migrations` 表（1 行）未删，留给 G3.4 一并处理。18 个历史缺口：用户决定（2026-12-10）全部登记为 baseline、不补跑。账本现为 60/60，`pnpm db:migrate status` 待执行 0、缺口 0。
- **G3.3**：三个 `ensure*Schema` 改成调 runner 后，启动不再全量重跑；模块目录的重号文件靠命名空间 version 区分。
- **G3.4**：可删候选 = 来源 8 全部 9 个文件 + `api/migrations/` 11 个 + 被账本覆盖后重复的 `db/migrations/047`、`031`（与 `setupAuthSchema` 重复）。

## 启动迁移（G3.3）

三个 `ensure*Schema` 经 `runBootSteps()`（`api/src/db/migrate.ts`）走账本：

- 清单和顺序不变（仍写在各自 `ensure*Schema.ts` 里）；已登记且校验和一致的跳过。启动日志每个模块一行 `applied N, pending M`，正常第二次启动全是 0。
- 引用的核心文件（048/049/050）用核心 version，和核心账本共用一行，不重复登记。
- **校验和变了：重跑一次并更新、打 ⚠️ 告警，不拒绝启动。** 历史上 30 个模块迁移文件在创建后被原地改过（如 `4743dae2` 修视图），沿用"改旧文件下次启动生效"的做法；核心目录仍是严格拒绝。新改动建议新开文件。
- 表锁超时跳过（`withBootLockTimeout`）与 42501 不登记，下次启动再试。执行与登记不在一个事务：执行完、登记前崩溃，下次再跑一次（幂等）。
- `setupMVPSchema()`（`DB_AUTO_MIGRATE=true` 才跑）的内联 DDL 不进账本，照旧（计划 §1.1）。
- `pnpm db:migrate status` 多一行各模块已登记数；`--database <库>` 同时覆盖 `DB_NAME` 与 `DATABASE_URL`，每次运行先打印实际目标库。

## 勘误（G3.2 复核 G3.1）

| G3.1 写的 | 实际 |
|---|---|
| 被代码引用的 12 个，47（摘要里又写 51）个无代码执行 | 读文件执行的只有 4 个；6 个是 DDL 抄进 TS；49 个无代码执行 |
| 003、006 各两个 | 各三个 |
| 28 个含 `DROP`/`DELETE` | 36 个（含 `UPDATE` 40 个） |
| 052、053、`l3_views` 的表不存在 | 都已应用（当时查错表名） |
| 225 张表 | 210 张基表 + 15 个视图 |
| content-library 32 个每次启动跑 | 只跑 15 个（G3.3 发现） |
