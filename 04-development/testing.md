# 测试

> ADR-007 G0.3。目标：不需要数据库的测试，任何人 clone 下来就能跑；需要真库的测试，只认 `TEST_DATABASE_URL`，绝不回落到开发库。

## 分层

| 层 | 目录 | 命令（在 `api/`） | 需要什么 |
|---|---|---|---|
| 单元测试 | `tests/unit/` | `npm test`（= `vitest run tests/unit`） | 只需 `pnpm install`。LLM、DB 一律 mock |
| [Scope 历史实验](../api/experiments/scope/README.md) | `experiments/scope/tests/` | `npm run test:scope-experiments` | 虚构样本，LLM、DB 一律 mock |
| 集成测试 | `tests/integration/` | `npm run test:integration` | 一个可丢弃的 PostgreSQL（含 pgvector） |
| 端到端 | `tests/e2e/` | 手动，按目录内的说明 | 完整运行的 API + 前端 |

CI（`.github/workflows/ci.yml`）分别运行日常单测和 Scope 历史实验单测，并通过 `npm run check:scope-experiments` 检查实验与回放脚本的类型。两组单测都无需数据库。

## 单元测试

```bash
cd api && npm test
```

不读 `api/.env`，不连数据库。守卫：`tests/unit/contracts/layering.test.ts` 保证
1. 默认 `vitest` 配置只包含 `tests/unit`；
2. `tests/unit` 和 `experiments/scope/tests` 里都不自己建连接池（`new Pool`）。允许 import `src/db/connection`，它的池是惰性的。需要 `query` 的单测用 `vi.mock`。

## 集成测试

```bash
cd api
npm run test:db:up                 # Docker 起一次性 PG（pgvector/pgvector:pg16，端口 54329）
export TEST_DATABASE_URL=postgres://test:test@localhost:54329/postgres
npm run test:integration
npm run test:db:down               # 数据不保留
```

没有 Docker 时，任何能连的 PostgreSQL 都行，但必须是**可丢弃**的：测试会建表、写数据（多数在临时 schema 里，少数不是）。库名用 `postgres`（`tests/helpers/workspaceTestDatabase.ts` 会校验）。

规则：
- 只认 `TEST_DATABASE_URL`。未设置时 `tests/integration/setup.ts` 直接抛错，整个运行失败，而不是静默跳过或连开发库。
- setup 会清掉进程里的 `DB_*` / `DATABASE_*`，再把 `DATABASE_URL` 指向测试库；并屏蔽 `api/.env`（dotenv）。所以被测代码里的任何连接方式都会落到测试库。
- 已有 Docker 镜像自带 pgvector；`pg_trgm`、`citext` 是自带 contrib。测试库用超级用户连接（`POSTGRES_USER` 默认就是超级用户），`CREATE EXTENSION` 不会因权限失败。

**本地没有 Docker 时这个脚本没有验证过**，第一次在有 Docker 的机器上跑通后请删掉这句。

### 现有集成测试盘点（2026-12-09，54 个文件）

| 目录 | 文件数 | 说明 |
|---|---|---|
| `tests/integration/content-library/` | 37 | 知识库引擎、图谱、质检 |
| `tests/integration/meeting-notes/` | 5 | 迁移、路由 |
| `tests/integration/kernel/` | 3 | outbox、advisory lock、迁移 |
| `tests/integration/`（根） | 3 | |
| `tests/integration/registry/` | 2 | |
| `tests/integration/tenancy/` | 2 | RLS |
| `tests/integration/ceo/` | 1 | |
| `tests/integration/expert-library/` | 1 | |

其中少数文件用 `describe.skipIf(!pool)` 自行判断：以前在没有库时静默跳过，现在 setup 会先抛错，不再静默。

## 新写测试时

- 不连库 → 放 `tests/unit/`，文件名 `*.test.ts`，DB 和 LLM 用 `vi.mock`。
- 必须连库 → 放 `tests/integration/`，直接用被测代码的连接方式，不要自己读环境变量决定是否跳过。
- 新增需要真库的目录时，同步更新上面的盘点表。
