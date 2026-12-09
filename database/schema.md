# 数据库结构从哪里来

> 本文件原是 v1 时期的 RSS 表说明（`rss_articles` 等），已过时，ADR-007 G3.4 改为指路。

库结构没有单一的 schema 文件，由以下几处按顺序建出来：

1. `api/src/db/connection.ts` 的 `setupMVPSchema()`：`DB_AUTO_MIGRATE=true` 时启动跑，内联 DDL，幂等。
2. 模块启动迁移：`ensureMeetingNotesSchema` / `ensureCeoSchema` / `ensureKnowledgeSchema` 按清单经账本 `kernel_migrations` 执行，每次启动只跑未应用或改过的文件。
3. 核心迁移目录 `api/src/db/migrations/`：`pnpm db:migrate status|probe|baseline|apply`（手工），账本同上。

各来源的细节、账本规则、历史缺口见 [MIGRATIONS.md](MIGRATIONS.md)。要看现有库的真实结构，直接 `pg_dump --schema-only`。
