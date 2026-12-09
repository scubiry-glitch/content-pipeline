# 路由认证盘点

> ADR-007 G1.1 · 生成于 2026-12-09 · 基准 `main @ 7b759ffd`
> 生成脚本：`cd api && npx tsx scripts/audit/route-auth-inventory.ts`（只读、静态解析；局限见脚本头注释）
> 用途：租户隔离线 T1 的输入。G1.2 已处理：除登记在 `tests/unit/contracts/route-auth.test.ts` PUBLIC_ROUTES 里的公开路由外全部需要登录；重跑本脚本后 none 应等于登记表条数（按挂载前缀计）。

## 总览

| 状态 | 条数 |
|---|---|
| authenticated | 774 |
| optional | 1 |
| none | 18 |
| 合计 | 793 |

"none" 里前端在用的，优先级最高（用户正在访问、却没有任何凭证校验）；"none" 且无人引用的，交给 G2.2 随组决定下线。

## 按文件

| 文件 | 挂载前缀 | 路由 | 已认证 | 可选认证 | 无认证 | 无认证且前端在用 |
|---|---|---|---|---|---|---|
| `routes/public-api.ts` | `/api/v3` | 17 | 5 | 1 | **11** |  |
| `routes/auth.ts` | `/api/auth` | 9 | 5 | 0 | **4** | 2 |
| `modules/meeting-notes/router.ts` | `/api/v1/meeting-notes` | 98 | 96 | 0 | **2** | 1 |
| `server.ts` | `/` | 1 | 0 | 0 | **1** | 1 |
| `routes/v1/index.ts` | `/api/v1` | 15 | 15 | 0 | **0** |  |
| `routes/v1/dailyFocus.ts` | `/api/v1` | 2 | 2 | 0 | **0** |  |
| `routes/v1/dailyPush.ts` | `/api/v1` | 3 | 3 | 0 | **0** |  |
| `routes/workspaces.ts` | `/api/workspaces` | 9 | 9 | 0 | **0** |  |
| `routes/admin/users.ts` | `/api/admin/users` | 3 | 3 | 0 | **0** |  |
| `routes/admin/audit.ts` | `/api/admin/audit` | 4 | 4 | 0 | **0** |  |
| `routes/production.ts` | `/api/v1/production` | 68 | 68 | 0 | **0** |  |
| `modules/research-products/routes.ts` | `/api/v1/research-products` | 13 | 13 | 0 | **0** |  |
| `routes/assets.ts` | `/api/v1/assets` | 27 | 27 | 0 | **0** |  |
| `routes/outputs.ts` | `/api/v1/outputs` | 2 | 2 | 0 | **0** |  |
| `routes/rss.ts` | `/api/v1/quality` | 20 | 20 | 0 | **0** |  |
| `routes/recommendation.ts` | `/api/v1/recommendations` | 4 | 4 | 0 | **0** |  |
| `routes/archive.ts` | `/api/v1/archive` | 11 | 11 | 0 | **0** |  |
| `routes/research.ts` | `/api/v1/research` | 5 | 5 | 0 | **0** |  |
| `routes/reports.ts` | `/api/v1/reports` | 8 | 8 | 0 | **0** |  |
| `routes/v34-reports.ts` | `/api/v1/quality/reports` | 7 | 7 | 0 | **0** |  |
| `routes/v34-hot-topics.ts` | `/api/v1/quality/hot-topics` | 14 | 14 | 0 | **0** |  |
| `routes/v34-assets.ts` | `/api/v1/quality/assets` | 7 | 7 | 0 | **0** |  |
| `routes/communityTopics.ts` | `/api/v1/quality/community` | 13 | 13 | 0 | **0** |  |
| `routes/streamingOutline.ts` | `/api/v1/planning` | 5 | 5 | 0 | **0** |  |
| `routes/streamingBlueTeam.ts` | `/api/v1/streaming/blue-team` | 3 | 3 | 0 | **0** |  |
| `routes/streamingSequential.ts` | `/api/v1/streaming/sequential` | 2 | 2 | 0 | **0** |  |
| `routes/v40-compliance.ts` | `/api/v1/compliance` | 9 | 9 | 0 | **0** |  |
| `routes/v41-orchestrator.ts` | `/api/v1/orchestrator` | 4 | 4 | 0 | **0** |  |
| `routes/v42-stage3.ts` | `/api/v1/stage3` | 20 | 20 | 0 | **0** |  |
| `routes/v43-prediction.ts` | `/api/v1/prediction` | 11 | 11 | 0 | **0** |  |
| `routes/v44-copilot.ts` | `/api/v1/copilot` | 17 | 17 | 0 | **0** |  |
| `routes/v45-i18n.ts` | `/api/v1/i18n` | 18 | 18 | 0 | **0** |  |
| `routes/experts.ts` | `/api/v1/experts` | 5 | 5 | 0 | **0** |  |
| `modules/expert-library/router.ts` | `/api/v1/expert-library` | 47 | 47 | 0 | **0** |  |
| `modules/content-library/routes/ingest.ts` | `/api/v1/knowledge/ingest` | 2 | 2 | 0 | **0** |  |
| `modules/content-library/router.ts` | `/api/v1/content-library` | 63 | 63 | 0 | **0** |  |
| `modules/content-library/routes/knowledge.ts` | `/api/v1/content-library` | 19 | 19 | 0 | **0** |  |
| `modules/meeting-notes/ingest/routes.ts` | `/api/v1/meeting-notes` | 8 | 8 | 0 | **0** |  |
| `modules/meeting-notes/meetingChat.ts` | `/api/v1/meeting-notes` | 3 | 3 | 0 | **0** |  |
| `modules/meeting-notes/routes/review.ts` | `/api/v1/meeting-notes` | 15 | 15 | 0 | **0** |  |
| `modules/ceo/router.ts` | `/api/v1/ceo` | 14 | 14 | 0 | **0** |  |
| `modules/ceo/rooms/compass/router.ts` | `/api/v1/ceo/compass` | 25 | 25 | 0 | **0** |  |
| `modules/ceo/rooms/boardroom/router.ts` | `/api/v1/ceo/boardroom` | 19 | 19 | 0 | **0** |  |
| `modules/ceo/rooms/tower/router.ts` | `/api/v1/ceo/tower` | 12 | 12 | 0 | **0** |  |
| `modules/ceo/rooms/war-room/router.ts` | `/api/v1/ceo/war-room` | 11 | 11 | 0 | **0** |  |
| `modules/ceo/rooms/situation/router.ts` | `/api/v1/ceo/situation` | 13 | 13 | 0 | **0** |  |
| `modules/ceo/rooms/balcony/router.ts` | `/api/v1/ceo/balcony` | 12 | 12 | 0 | **0** |  |
| `modules/ceo/panorama/router.ts` | `/api/v1/ceo/panorama` | 1 | 1 | 0 | **0** |  |
| `modules/ceo/brain/router.ts` | `/api/v1/ceo/brain` | 2 | 2 | 0 | **0** |  |
| `modules/ceo/rooms/people-agents/router.ts` | `/api/v1/ceo/people` | 3 | 3 | 0 | **0** |  |
| `routes/favorites.ts` | `/api/v1/favorites` | 5 | 5 | 0 | **0** |  |
| `routes/sentiment.ts` | `/api/v1/sentiment<br>/api/v1/quality/sentiment` | 14 | 14 | 0 | **0** |  |
| `routes/llm.ts` | `/api/llm` | 6 | 6 | 0 | **0** |  |
| `routes/langgraph.ts` | `/api/v1/langgraph` | 9 | 9 | 0 | **0** |  |
| `routes/ai-processing.ts` | `/api/v1/ai` | 15 | 15 | 0 | **0** |  |
| `routes/assets-ai-processing.ts` | `/api/v1/ai/assets` | 12 | 12 | 0 | **0** |  |
| `routes/taxonomy.ts` | `/api/v1/taxonomy` | 9 | 9 | 0 | **0** |  |

## 无认证路由清单（18 条）

建议列的预设：**加认证** = 前端在用或有写操作；**随组决定** = v1 遗留、前端不在用；**保持公开** = 需要你给理由。

| # | 方法 | 路径 | 文件 | webapp 引用 | api 内部引用 | 建议 |
|---|---|---|---|---|---|---|
| 1 | POST | `/api/auth/login` | `routes/auth.ts` |  |  | 加认证（写操作） |
| 2 | GET | `/api/auth/oauth/:provider/callback` | `routes/auth.ts` | 1 | 1 | **加认证** |
| 3 | GET | `/api/auth/oauth/:provider/start` | `routes/auth.ts` | 1 | 1 | **加认证** |
| 4 | GET | `/api/auth/oauth/status` | `routes/auth.ts` |  |  | 随组决定 |
| 5 | GET | `/api/v1/meeting-notes/health` | `modules/meeting-notes/router.ts` |  |  | 随组决定 |
| 6 | GET | `/api/v1/meeting-notes/shared/:token` | `modules/meeting-notes/router.ts` | 1 |  | **加认证** |
| 7 | GET | `/api/v3/health` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 8 | GET | `/api/v3/hot-topics` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 9 | GET | `/api/v3/hot-topics/:topicId` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 10 | GET | `/api/v3/quality/score` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 11 | GET | `/api/v3/rss/items` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 12 | GET | `/api/v3/rss/items/:itemId` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 13 | GET | `/api/v3/rss/search` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 14 | GET | `/api/v3/rss/sources` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 15 | GET | `/api/v3/rss/stats` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 16 | GET | `/api/v3/sentiment/history` | `routes/public-api.ts` |  |  | 随组决定 |
| 17 | GET | `/api/v3/sentiment/msi` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 18 | GET | `/health` | `server.ts` | 4 | 7 | **加认证** |

## 未挂载的路由文件（7 个）

源码里有路由声明，但 server.ts 的插件树到不了。要么已经死掉（交 G2.1），要么用了本脚本不认的挂载方式（请人工核对）。

| 文件 | 路由声明数 | webapp 是否引用其路径 |
|---|---|---|
| `modules/content-library/routes/goldQc.ts` | 3 | 是 |
| `modules/content-library/routes/graphActions.ts` | 3 | 是 |
| `modules/content-library/routes/infographic.ts` | 2 | 是 |
| `modules/content-library/routes/operations.ts` | 6 | 是 |
| `modules/content-library/routes/storylineEdits.ts` | 2 | 是 |
| `modules/content-library/routes/timelineRules.ts` | 2 | 是 |
| `modules/content-library/routes/topicCandidates.ts` | 3 | 是 |

## 可选认证路由（1 条，匿名可访问，登录后有个性化）

| 方法 | 路径 | 文件 | webapp 引用 |
|---|---|---|---|
| GET | `/api/v3/recommendations` | `routes/public-api.ts` |  |

## 条件钩子覆盖的路由（0 条）

这些路由只在路径带参数时才认证（如 `/x/:id`），同文件的 `/x` 列表接口若不在上表就是真的无认证。核对时请留意。

| 方法 | 路径 | 文件 | 依据 |
|---|---|---|---|
