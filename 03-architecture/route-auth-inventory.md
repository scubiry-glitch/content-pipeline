# 路由认证盘点

> ADR-007 G1.1 · 生成于 2026-12-09 · 基准 `main @ ccdcb074`
> 生成脚本：`cd api && npx tsx scripts/audit/route-auth-inventory.ts`（只读、静态解析；局限见脚本头注释）
> 用途：G1.2 补齐认证的输入；租户隔离线 T1 的输入。**待用户逐组确认**。

## 总览

| 状态 | 条数 |
|---|---|
| authenticated | 614 |
| optional | 1 |
| none | 178 |
| 合计 | 793 |

"none" 里前端在用的，优先级最高（用户正在访问、却没有任何凭证校验）；"none" 且无人引用的，交给 G2.2 随组决定下线。

## 按文件

| 文件 | 挂载前缀 | 路由 | 已认证 | 可选认证 | 无认证 | 无认证且前端在用 |
|---|---|---|---|---|---|---|
| `modules/content-library/router.ts` | `/api/v1/content-library` | 63 | 6 | 0 | **57** | 17 |
| `modules/expert-library/router.ts` | `/api/v1/expert-library` | 47 | 6 | 0 | **41** | 15 |
| `routes/sentiment.ts` | `/api/v1/sentiment<br>/api/v1/quality/sentiment` | 14 | 0 | 0 | **14** |  |
| `routes/communityTopics.ts` | `/api/v1/quality/community` | 13 | 0 | 0 | **13** |  |
| `routes/public-api.ts` | `/api/v3` | 17 | 4 | 1 | **12** |  |
| `routes/langgraph.ts` | `/api/v1/langgraph` | 9 | 0 | 0 | **9** |  |
| `routes/llm.ts` | `/api/llm` | 6 | 0 | 0 | **6** |  |
| `routes/streamingOutline.ts` | `/api/v1/planning` | 5 | 0 | 0 | **5** |  |
| `routes/auth.ts` | `/api/auth` | 9 | 5 | 0 | **4** | 2 |
| `modules/meeting-notes/router.ts` | `/api/v1/meeting-notes` | 98 | 94 | 0 | **4** | 2 |
| `routes/taxonomy.ts` | `/api/v1/taxonomy` | 9 | 5 | 0 | **4** |  |
| `routes/streamingBlueTeam.ts` | `/api/v1/streaming/blue-team` | 3 | 0 | 0 | **3** | 3 |
| `routes/v45-i18n.ts` | `/api/v1/i18n` | 18 | 15 | 0 | **3** |  |
| `routes/streamingSequential.ts` | `/api/v1/streaming/sequential` | 2 | 0 | 0 | **2** | 2 |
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
| `routes/v40-compliance.ts` | `/api/v1/compliance` | 9 | 9 | 0 | **0** |  |
| `routes/v41-orchestrator.ts` | `/api/v1/orchestrator` | 4 | 4 | 0 | **0** |  |
| `routes/v42-stage3.ts` | `/api/v1/stage3` | 20 | 20 | 0 | **0** |  |
| `routes/v43-prediction.ts` | `/api/v1/prediction` | 11 | 11 | 0 | **0** |  |
| `routes/v44-copilot.ts` | `/api/v1/copilot` | 17 | 17 | 0 | **0** |  |
| `routes/experts.ts` | `/api/v1/experts` | 5 | 5 | 0 | **0** |  |
| `modules/content-library/routes/ingest.ts` | `/api/v1/knowledge/ingest` | 2 | 2 | 0 | **0** |  |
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
| `routes/ai-processing.ts` | `/api/v1/ai` | 15 | 15 | 0 | **0** |  |
| `routes/assets-ai-processing.ts` | `/api/v1/ai/assets` | 12 | 12 | 0 | **0** |  |

## 无认证路由清单（178 条）

建议列的预设：**加认证** = 前端在用或有写操作；**随组决定** = v1 遗留、前端不在用；**保持公开** = 需要你给理由。

| # | 方法 | 路径 | 文件 | webapp 引用 | api 内部引用 | 建议 |
|---|---|---|---|---|---|---|
| 1 | POST | `/api/auth/login` | `routes/auth.ts` |  |  | 加认证（写操作） |
| 2 | GET | `/api/auth/oauth/:provider/callback` | `routes/auth.ts` | 1 | 1 | **加认证** |
| 3 | GET | `/api/auth/oauth/:provider/start` | `routes/auth.ts` | 1 | 1 | **加认证** |
| 4 | GET | `/api/auth/oauth/status` | `routes/auth.ts` |  |  | 随组决定 |
| 5 | POST | `/api/llm/chat/completions` | `routes/llm.ts` |  |  | 加认证（写操作） |
| 6 | POST | `/api/llm/kimi-coding/chat` | `routes/llm.ts` |  | 1 | 加认证（写操作） |
| 7 | GET | `/api/llm/model-config` | `routes/llm.ts` |  |  | 随组决定 |
| 8 | PUT | `/api/llm/model-config` | `routes/llm.ts` |  |  | 加认证（写操作） |
| 9 | GET | `/api/llm/providers` | `routes/llm.ts` |  | 1 | 随组决定 |
| 10 | POST | `/api/llm/test-provider` | `routes/llm.ts` |  |  | 加认证（写操作） |
| 11 | GET | `/api/v1/content-library/beliefs/:beliefId/timeline` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 12 | POST | `/api/v1/content-library/beliefs/recompute` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 13 | GET | `/api/v1/content-library/cards/:entityId` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 14 | POST | `/api/v1/content-library/communities/recompute` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 15 | GET | `/api/v1/content-library/consensus/:topic` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 16 | GET | `/api/v1/content-library/contradictions` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 17 | POST | `/api/v1/content-library/contradictions/recall` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 18 | GET | `/api/v1/content-library/cross-domain/:entityId` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 19 | GET | `/api/v1/content-library/delta` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 20 | GET | `/api/v1/content-library/dropdown/beliefs` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 21 | GET | `/api/v1/content-library/dropdown/domains` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 22 | GET | `/api/v1/content-library/dropdown/entities` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 23 | GET | `/api/v1/content-library/entities` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 24 | GET | `/api/v1/content-library/entities/:entityId/graph` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 25 | GET | `/api/v1/content-library/facts` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 26 | GET | `/api/v1/content-library/facts/key` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 27 | GET | `/api/v1/content-library/facts/low-quality` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 28 | POST | `/api/v1/content-library/facts/mark-for-reextract` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 29 | GET | `/api/v1/content-library/freshness/stale` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 30 | GET | `/api/v1/content-library/gaps` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 31 | GET | `/api/v1/content-library/recommendations/:taskType` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 32 | POST | `/api/v1/content-library/reextract` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 33 | GET | `/api/v1/content-library/reextract/jobs` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 34 | GET | `/api/v1/content-library/reextract/jobs/:jobId` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 35 | DELETE | `/api/v1/content-library/reextract/jobs/:jobId` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 36 | GET | `/api/v1/content-library/reextract/jobs/:jobId/quality` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 37 | GET | `/api/v1/content-library/reextract/jobs/:jobId/stream` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 38 | GET | `/api/v1/content-library/reextract/preview` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 39 | POST | `/api/v1/content-library/reextract/start` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 40 | POST | `/api/v1/content-library/relations/recompute` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 41 | POST | `/api/v1/content-library/search` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 42 | POST | `/api/v1/content-library/search/append` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 43 | POST | `/api/v1/content-library/search/suggest` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 44 | GET | `/api/v1/content-library/stats/overview` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 45 | POST | `/api/v1/content-library/synthesize` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 46 | GET | `/api/v1/content-library/synthesize/cache` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 47 | GET | `/api/v1/content-library/synthesize/cache/stats` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 48 | GET | `/api/v1/content-library/synthesize/pregenerate/jobs` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 49 | GET | `/api/v1/content-library/synthesize/pregenerate/jobs/:jobId` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 50 | DELETE | `/api/v1/content-library/synthesize/pregenerate/jobs/:jobId` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 51 | GET | `/api/v1/content-library/synthesize/pregenerate/jobs/:jobId/stream` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 52 | POST | `/api/v1/content-library/synthesize/pregenerate/start` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 53 | PUT | `/api/v1/content-library/tasks/:taskId/purpose` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 54 | GET | `/api/v1/content-library/tasks/:taskId/purpose` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 55 | POST | `/api/v1/content-library/topics/enrich` | `modules/content-library/router.ts` |  |  | 加认证（写操作） |
| 56 | GET | `/api/v1/content-library/topics/recommended` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 57 | GET | `/api/v1/content-library/trends/:entityId` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 58 | GET | `/api/v1/content-library/zep/beliefs/:proposition/timeline` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 59 | GET | `/api/v1/content-library/zep/contradictions/:subject` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 60 | GET | `/api/v1/content-library/zep/cross-domain/:entity` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 61 | GET | `/api/v1/content-library/zep/entities/:name/graph` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 62 | GET | `/api/v1/content-library/zep/status` | `modules/content-library/router.ts` |  |  | 随组决定 |
| 63 | GET | `/api/v1/content-library/zep/sync/jobs` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 64 | GET | `/api/v1/content-library/zep/sync/jobs/:jobId` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 65 | DELETE | `/api/v1/content-library/zep/sync/jobs/:jobId` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 66 | GET | `/api/v1/content-library/zep/sync/jobs/:jobId/stream` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 67 | POST | `/api/v1/content-library/zep/sync/start` | `modules/content-library/router.ts` | 1 |  | **加认证** |
| 68 | POST | `/api/v1/expert-library/asset-annotations` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 69 | GET | `/api/v1/expert-library/asset-annotations/:assetId` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 70 | POST | `/api/v1/expert-library/asset-credibility` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 71 | POST | `/api/v1/expert-library/calibrate/:id` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 72 | POST | `/api/v1/expert-library/chat` | `modules/expert-library/router.ts` | 1 |  | **加认证** |
| 73 | POST | `/api/v1/expert-library/chat/stream` | `modules/expert-library/router.ts` | 1 |  | **加认证** |
| 74 | POST | `/api/v1/expert-library/debate` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 75 | GET | `/api/v1/expert-library/debates` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 76 | GET | `/api/v1/expert-library/debates/:id` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 77 | PATCH | `/api/v1/expert-library/debates/:id/hide` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 78 | PATCH | `/api/v1/expert-library/debates/:id/rate` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 79 | GET | `/api/v1/expert-library/experts` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 80 | POST | `/api/v1/expert-library/experts` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 81 | GET | `/api/v1/expert-library/experts/:id` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 82 | PATCH | `/api/v1/expert-library/experts/:id` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 83 | PUT | `/api/v1/expert-library/experts/:id` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 84 | DELETE | `/api/v1/expert-library/experts/:id` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 85 | GET | `/api/v1/expert-library/experts/:id/feedback-history` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 86 | GET | `/api/v1/expert-library/experts/:id/invocations` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 87 | GET | `/api/v1/expert-library/experts/:id/knowledge` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 88 | POST | `/api/v1/expert-library/experts/:id/knowledge` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 89 | DELETE | `/api/v1/expert-library/experts/:id/knowledge/:sid` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 90 | GET | `/api/v1/expert-library/experts/:id/performance` | `modules/expert-library/router.ts` | 8 |  | **加认证** |
| 91 | GET | `/api/v1/expert-library/experts/full` | `modules/expert-library/router.ts` | 1 |  | **加认证** |
| 92 | POST | `/api/v1/expert-library/feedback` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 93 | POST | `/api/v1/expert-library/hot-topic-perspectives` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 94 | GET | `/api/v1/expert-library/hot-topic-perspectives/:topicId` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 95 | POST | `/api/v1/expert-library/invoke` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 96 | GET | `/api/v1/expert-library/mental-models` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 97 | GET | `/api/v1/expert-library/mental-models/:name` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 98 | GET | `/api/v1/expert-library/mental-models/catalog` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 99 | POST | `/api/v1/expert-library/mental-models/refresh` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 100 | POST | `/api/v1/expert-library/review-outline` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 101 | POST | `/api/v1/expert-library/scheduling/assign` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 102 | PUT | `/api/v1/expert-library/scheduling/availability/:id` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 103 | GET | `/api/v1/expert-library/scheduling/available` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 104 | POST | `/api/v1/expert-library/scheduling/complete` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 105 | POST | `/api/v1/expert-library/scheduling/recommend` | `modules/expert-library/router.ts` |  |  | 加认证（写操作） |
| 106 | GET | `/api/v1/expert-library/scheduling/workload/:id` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 107 | GET | `/api/v1/expert-library/scheduling/workloads` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 108 | GET | `/api/v1/expert-library/stats/overview` | `modules/expert-library/router.ts` |  |  | 随组决定 |
| 109 | GET | `/api/v1/i18n/languages` | `routes/v45-i18n.ts` |  |  | 随组决定 |
| 110 | GET | `/api/v1/i18n/languages/:code` | `routes/v45-i18n.ts` |  |  | 随组决定 |
| 111 | GET | `/api/v1/i18n/languages/default` | `routes/v45-i18n.ts` |  |  | 随组决定 |
| 112 | GET | `/api/v1/langgraph/graph` | `routes/langgraph.ts` |  |  | 随组决定 |
| 113 | POST | `/api/v1/langgraph/tasks` | `routes/langgraph.ts` |  |  | 加认证（写操作） |
| 114 | GET | `/api/v1/langgraph/tasks/:threadId/annotations` | `routes/langgraph.ts` |  |  | 随组决定 |
| 115 | GET | `/api/v1/langgraph/tasks/:threadId/detail` | `routes/langgraph.ts` |  |  | 随组决定 |
| 116 | GET | `/api/v1/langgraph/tasks/:threadId/history` | `routes/langgraph.ts` |  |  | 随组决定 |
| 117 | POST | `/api/v1/langgraph/tasks/:threadId/resume` | `routes/langgraph.ts` |  |  | 加认证（写操作） |
| 118 | GET | `/api/v1/langgraph/tasks/:threadId/review-config` | `routes/langgraph.ts` |  |  | 随组决定 |
| 119 | GET | `/api/v1/langgraph/tasks/:threadId/state` | `routes/langgraph.ts` |  |  | 随组决定 |
| 120 | GET | `/api/v1/langgraph/tasks/:threadId/stream` | `routes/langgraph.ts` |  |  | 随组决定 |
| 121 | GET | `/api/v1/meeting-notes/` | `modules/meeting-notes/router.ts` | 7 | 5 | **加认证** |
| 122 | GET | `/api/v1/meeting-notes/config/axis-recompute` | `modules/meeting-notes/router.ts` |  |  | 随组决定 |
| 123 | GET | `/api/v1/meeting-notes/health` | `modules/meeting-notes/router.ts` |  |  | 随组决定 |
| 124 | GET | `/api/v1/meeting-notes/shared/:token` | `modules/meeting-notes/router.ts` | 1 |  | **加认证** |
| 125 | POST | `/api/v1/planning/stream` | `routes/streamingOutline.ts` |  |  | 加认证（写操作） |
| 126 | POST | `/api/v1/planning/stream/layer` | `routes/streamingOutline.ts` |  |  | 加认证（写操作） |
| 127 | GET | `/api/v1/planning/stream/progress/:taskId` | `routes/streamingOutline.ts` |  |  | 随组决定 |
| 128 | POST | `/api/v1/planning/stream/sse` | `routes/streamingOutline.ts` |  |  | 加认证（写操作） |
| 129 | GET | `/api/v1/planning/stream/versions/:taskId` | `routes/streamingOutline.ts` |  |  | 随组决定 |
| 130 | POST | `/api/v1/quality/community/crawl` | `routes/communityTopics.ts` |  |  | 加认证（写操作） |
| 131 | GET | `/api/v1/quality/community/platforms` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 132 | GET | `/api/v1/quality/community/stats` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 133 | GET | `/api/v1/quality/community/topics` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 134 | GET | `/api/v1/quality/community/topics/:id` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 135 | GET | `/api/v1/quality/community/topics/by-platform` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 136 | GET | `/api/v1/quality/community/unified` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 137 | GET | `/api/v1/quality/community/unified/cross-platform` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 138 | POST | `/api/v1/quality/community/unify` | `routes/communityTopics.ts` |  |  | 加认证（写操作） |
| 139 | POST | `/api/v1/quality/community/verify/:id` | `routes/communityTopics.ts` |  |  | 加认证（写操作） |
| 140 | GET | `/api/v1/quality/community/weibo/hot` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 141 | GET | `/api/v1/quality/community/xiaohongshu/hot` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 142 | GET | `/api/v1/quality/community/zhihu/hot` | `routes/communityTopics.ts` |  |  | 随组决定 |
| 143 | GET | `/api/v1/quality/sentiment/alerts` | `routes/sentiment.ts` |  |  | 随组决定 |
| 144 | POST | `/api/v1/quality/sentiment/analyze` | `routes/sentiment.ts` |  |  | 加认证（写操作） |
| 145 | POST | `/api/v1/quality/sentiment/batch-analyze` | `routes/sentiment.ts` |  |  | 加认证（写操作） |
| 146 | GET | `/api/v1/quality/sentiment/msi` | `routes/sentiment.ts` |  |  | 随组决定 |
| 147 | GET | `/api/v1/quality/sentiment/stats` | `routes/sentiment.ts` |  |  | 随组决定 |
| 148 | GET | `/api/v1/quality/sentiment/topic/:topicId` | `routes/sentiment.ts` |  |  | 随组决定 |
| 149 | GET | `/api/v1/quality/sentiment/trend/:topicId` | `routes/sentiment.ts` |  |  | 随组决定 |
| 150 | GET | `/api/v1/sentiment/alerts` | `routes/sentiment.ts` |  |  | 随组决定 |
| 151 | POST | `/api/v1/sentiment/analyze` | `routes/sentiment.ts` |  |  | 加认证（写操作） |
| 152 | POST | `/api/v1/sentiment/batch-analyze` | `routes/sentiment.ts` |  |  | 加认证（写操作） |
| 153 | GET | `/api/v1/sentiment/msi` | `routes/sentiment.ts` |  |  | 随组决定 |
| 154 | GET | `/api/v1/sentiment/stats` | `routes/sentiment.ts` |  |  | 随组决定 |
| 155 | GET | `/api/v1/sentiment/topic/:topicId` | `routes/sentiment.ts` |  |  | 随组决定 |
| 156 | GET | `/api/v1/sentiment/trend/:topicId` | `routes/sentiment.ts` |  |  | 随组决定 |
| 157 | GET | `/api/v1/streaming/blue-team/:taskId` | `routes/streamingBlueTeam.ts` | 1 | 1 | **加认证** |
| 158 | POST | `/api/v1/streaming/blue-team/:taskId/start` | `routes/streamingBlueTeam.ts` | 1 | 1 | **加认证** |
| 159 | GET | `/api/v1/streaming/blue-team/:taskId/status` | `routes/streamingBlueTeam.ts` | 1 | 1 | **加认证** |
| 160 | GET | `/api/v1/streaming/sequential/:taskId` | `routes/streamingSequential.ts` | 1 | 1 | **加认证** |
| 161 | GET | `/api/v1/streaming/sequential/:taskId/status` | `routes/streamingSequential.ts` | 1 | 1 | **加认证** |
| 162 | GET | `/api/v1/taxonomy/domains` | `routes/taxonomy.ts` |  |  | 随组决定 |
| 163 | GET | `/api/v1/taxonomy/domains/:code/usage` | `routes/taxonomy.ts` |  |  | 随组决定 |
| 164 | GET | `/api/v1/taxonomy/domains/tree` | `routes/taxonomy.ts` |  |  | 随组决定 |
| 165 | GET | `/api/v1/taxonomy/resolve` | `routes/taxonomy.ts` |  |  | 随组决定 |
| 166 | GET | `/api/v3/health` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 167 | GET | `/api/v3/hot-topics` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 168 | GET | `/api/v3/hot-topics/:topicId` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 169 | GET | `/api/v3/quality/score` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 170 | GET | `/api/v3/rss/items` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 171 | GET | `/api/v3/rss/items/:itemId` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 172 | GET | `/api/v3/rss/search` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 173 | GET | `/api/v3/rss/sources` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 174 | GET | `/api/v3/rss/stats` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 175 | POST | `/api/v3/sentiment/analyze` | `routes/public-api.ts` |  | 1 | 加认证（写操作） |
| 176 | GET | `/api/v3/sentiment/history` | `routes/public-api.ts` |  |  | 随组决定 |
| 177 | GET | `/api/v3/sentiment/msi` | `routes/public-api.ts` |  | 1 | 随组决定 |
| 178 | GET | `/health` | `server.ts` | 4 | 7 | **加认证** |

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
