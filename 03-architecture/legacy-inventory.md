# v1–v7 遗留清单与引用图

> ADR-007 G2.1 · 生成脚本：`cd api && npx tsx scripts/audit/legacy-inventory.ts`（只读、静态解析；局限见脚本头注）。
> 用途：G2.2 逐组决定的输入。建议列只是建议。

## 按功能组

覆盖：`src/routes/` 40 个文件、`src/services/` 104 个、`src/agents/` 8 个。

| 功能组 | 说明 | 路由文件 / 条数（前端在用条数） | service | agents | 近 90 天提交 | 建议 |
|---|---|---|---|---|---|---|
| App 4 生产流水线（v1） | 任务 → 研究 → 初稿 → 评审 → 定稿 | 10 / 149（88） | 57 | 8 | 0 | 冻结（ADR-007 §App 4；蓝军评审并入前不下线） |
| v1 契约（dailyFocus / dailyPush / schema） |  | 5 / 15（3） | 0 | 0 | 0 | 冻结 |
| 内核（v2） | 登录、工作区、管理后台 | 4 / 25（2） | 5 | 0 | 0 | 并入内核 |
| v5.x 流式 | 规划、蓝军、顺序评审 | 4 / 23（5） | 5 | 0 | 0 | 并入 App 4（冻结） |
| v3.4 质量 | 质量分、热点、质量报告 | 3 / 28（0） | 0 | 0 | 0 | 冻结 |
| LLM 与配置 |  | 2 / 15（0） | 3 | 0 | 0 | 冻结（Phase 4 收口配置时处理） |
| RSS | 含 /api/v3 公开 API | 2 / 37（15） | 1 | 0 | 0 | 并入 content-library |
| v2.0 专家 | 已被 modules/expert-library 取代 | 1 / 5（0） | 20 | 0 | 0 | 下线候选：被 modules/expert-library 取代 |
| LangGraph | 前端 /lg-tasks；近 90 天 0 提交 | 1 / 9（0） | 0 | 0 | 0 | 下线候选：无近期提交，功能与流式评审重叠 |
| 其他 |  | 1 / 8（0） | 1 | 0 | 0 | 待定 |
| v2.2 情感 |  | 1 / 7（0） | 1 | 0 | 0 | 冻结 |
| v4.0 合规 |  | 1 / 9（0） | 1 | 0 | 0 | 冻结 |
| v4.1 编排 |  | 1 / 4（0） | 1 | 0 | 0 | 冻结 |
| v4.2 Stage3 |  | 1 / 20（0） | 1 | 0 | 0 | 冻结 |
| v4.3 预测 |  | 1 / 11（0） | 1 | 0 | 0 | 冻结 |
| v4.4 Copilot |  | 1 / 17（0） | 1 | 0 | 0 | 冻结 |
| v4.5 i18n |  | 1 / 18（0） | 2 | 0 | 0 | 冻结 |
| Zep | 外部图谱服务，content-library 在用 | 0 / 0（0） | 4 | 0 | 0 | 并入 content-library |

## 路由文件

| 文件 | 组 | 挂载前缀 | 条数 | 前端在用 | 近 90 天提交 | 表 |
|---|---|---|---|---|---|---|
| `routes/admin/audit.ts` | 内核（v2） | `/api/admin/audit` | 4 | 0 | 0 | auth_audit_log |
| `routes/admin/users.ts` | 内核（v2） | `/api/admin/users` | 3 | 0 | 0 | auth_audit_log, auth_sessions, user_identities, users, workspace_members, workspaces |
| `routes/ai-processing.ts` | App 4 生产流水线（v1） | `/api/v1/ai` | 15 | 0 | 0 | ai_alerts, ai_error_cases, ai_feedback, ai_processing_logs, ai_processing_metrics, ai_task_recommendations, rss_item_ai_analysis, rss_items |
| `routes/archive.ts` | App 4 生产流水线（v1） | `/api/v1/archive` | 11 | 0 | 0 | blue_team_reviews, draft_edits, draft_versions, research_annotations, task_archives, task_logs, tasks, workspaces |
| `routes/assets-ai-processing.ts` | App 4 生产流水线（v1） | `/api/v1/ai/assets` | 12 | 5 | 0 | ai_task_recommendations, asset_ai_analysis, asset_content_chunks, asset_deep_analysis, asset_duplicate_results, asset_embeddings, assets, rss_item_ai_analysis, rss_items, themes |
| `routes/assets.ts` | App 4 生产流水线（v1） | `/api/v1/assets` | 27 | 18 | 0 | asset_directory_bindings, asset_quotes, asset_themes, asset_tracked_files, assets, content_facts, production_tasks, workspaces |
| `routes/auth.ts` | 内核（v2） | `/api/auth` | 9 | 2 | 0 | auth_audit_log, auth_sessions, user_identities, users, workspace_members, workspaces |
| `routes/communityTopics.ts` | v5.x 流式 | `/api/v1/quality/community` | 13 | 0 | 0 | community_topics, rss_items, unified_topics, web_search_results |
| `routes/experts.ts` | v2.0 专家 | `/api/v1/experts` | 5 | 0 | 0 | experts |
| `routes/favorites.ts` | App 4 生产流水线（v1） | `/api/v1/favorites` | 5 | 0 | 0 | favorite_reports, workspaces |
| `routes/langgraph.ts` | LangGraph | `/api/v1/langgraph` | 9 | 0 | 0 | draft_annotations, draft_versions, tasks |
| `routes/llm.ts` | LLM 与配置 | `/api/llm` | 6 | 0 | 0 | — |
| `routes/meetingNotes.ts` | App 4 生产流水线（v1） | `/` | 0 | 0 | 0 | — |
| `routes/outputs.ts` | App 4 生产流水线（v1） | `/api/v1/outputs` | 2 | 0 | 0 | outputs |
| `routes/production.ts` | App 4 生产流水线（v1） | `/api/v1/production` | 68 | 65 | 0 | blue_team_reviews, draft_edits, draft_generation_progress, draft_intermediate_versions, draft_revision_progress, draft_revisions, draft_version_tree, draft_versions, expert_reviews, experts, jsonb_array_elements, outline_comments, outline_versions, question_decisions, research_annotations, review_chains, review_reports, task_logs, task_review_progress, tasks, workspaces |
| `routes/public-api.ts` | RSS | `/api/v3` | 17 | 0 | 0 | assets, content_keyword_relations, hot_topic_articles, hot_topics, keyword_stats, market_sentiment_index, rss_fetch_logs, rss_items, source_authority, user_interests, user_recommendation_feedback |
| `routes/recommendation.ts` | App 4 生产流水线（v1） | `/api/v1/recommendations` | 4 | 0 | 0 | assets, blue_team_reviews, recommendation_logs, rss_items, tasks, workspaces |
| `routes/reports.ts` | 其他 | `/api/v1/reports` | 8 | 0 | 0 | reports |
| `routes/research.ts` | App 4 生产流水线（v1） | `/api/v1/research` | 5 | 0 | 0 | assets, research_annotations, rss_items, tasks |
| `routes/rss.ts` | RSS | `/` | 20 | 15 | 0 | assets, content_keyword_relations, hot_topics, keyword_stats, rss_fetch_logs, rss_items, source_authority, workspaces |
| `routes/sentiment.ts` | v2.2 情感 | `/api/v1/quality/sentiment` | 7 | 0 | 0 | hot_topics, sentiment_analysis |
| `routes/streamingBlueTeam.ts` | v5.x 流式 | `/api/v1/streaming/blue-team` | 3 | 3 | 0 | blue_team_reviews, draft_versions, question_decisions, tasks |
| `routes/streamingOutline.ts` | v5.x 流式 | `/api/v1/planning` | 5 | 0 | 0 | outline_generation_progress, outline_versions, tasks |
| `routes/streamingSequential.ts` | v5.x 流式 | `/api/v1/streaming/sequential` | 2 | 2 | 0 | expert_reviews, review_chains, task_review_progress, tasks |
| `routes/taxonomy.ts` | LLM 与配置 | `/api/v1/taxonomy` | 9 | 0 | 0 | asset_themes, assets, content_facts, expert_library, pg_attribute, taxonomy_audit_log, taxonomy_domains |
| `routes/v1/dailyFocus.ts` | v1 契约（dailyFocus / dailyPush / schema） | **未挂载** | 0 | 0 | 0 | — |
| `routes/v1/dailyPush.ts` | v1 契约（dailyFocus / dailyPush / schema） | **未挂载** | 0 | 0 | 0 | — |
| `routes/v1/index.ts` | v1 契约（dailyFocus / dailyPush / schema） | `/api/v1` | 15 | 3 | 0 | assets, ceo_l4_dirty, mn_runs, mn_scopes, v_mn_meeting, workspaces |
| `routes/v1/knowledgeSchema.ts` | v1 契约（dailyFocus / dailyPush / schema） | **未挂载** | 0 | 0 | 0 | — |
| `routes/v1/schema.ts` | v1 契约（dailyFocus / dailyPush / schema） | **未挂载** | 0 | 0 | 0 | — |
| `routes/v34-assets.ts` | v3.4 质量 | `/api/v1/quality/assets` | 7 | 0 | 0 | assets, reports, workspaces |
| `routes/v34-hot-topics.ts` | v3.4 质量 | `/api/v1/quality/hot-topics` | 14 | 0 | 0 | assets, community_topics, content_keyword_relations, hot_topics, keyword_stats, report_hot_topic_relations, rss_fetch_logs, rss_items, source_authority, unified_topics, user_hot_topic_follows, web_search_results, workspaces |
| `routes/v34-reports.ts` | v3.4 质量 | `/api/v1/quality/reports` | 7 | 0 | 0 | assets, hot_topics, report_hot_topic_relations, reports |
| `routes/v40-compliance.ts` | v4.0 合规 | `/api/v1/compliance` | 9 | 0 | 0 | compliance_logs, compliance_rules |
| `routes/v41-orchestrator.ts` | v4.1 编排 | `/api/v1/orchestrator` | 4 | 0 | 0 | expert_profiles, task_queue, workflow_rules |
| `routes/v42-stage3.ts` | v4.2 Stage3 | `/api/v1/stage3` | 20 | 0 | 0 | draft_annotations, draft_change_logs, draft_chat_sessions, draft_versions |
| `routes/v43-prediction.ts` | v4.3 预测 | `/api/v1/prediction` | 11 | 0 | 0 | content_performance_history, content_predictions, scheduled_publishes |
| `routes/v44-copilot.ts` | v4.4 Copilot | `/api/v1/copilot` | 17 | 0 | 0 | copilot_messages, copilot_sessions, copilot_skills |
| `routes/v45-i18n.ts` | v4.5 i18n | `/api/v1/i18n` | 18 | 0 | 0 | language_settings, terminology_entries, translation_memory, translations |
| `routes/workspaces.ts` | 内核（v2） | `/api/workspaces` | 9 | 0 | 0 | auth_audit_log, auth_sessions, users, workspace_members, workspaces |

## services 与 agents（引用图）

"被引"列：**M** = modules（v2 在用），**R** = 旧壳路由 / server.ts，**O** = 其它。三者皆空 = 疑似死代码。

| 文件 | 组 | 被引 | 引用者（节选） | 近 90 天提交 | 判断 |
|---|---|---|---|---|---|
| `agents/base.ts` | App 4 生产流水线（v1） | O | agents/blueTeam.ts, agents/index.ts, agents/planner.ts | 0 | 混合 |
| `agents/blueTeam.ts` | App 4 生产流水线（v1） | O | services/pipeline.ts, services/reviewDecision.ts, agents/index.ts | 0 | 混合 |
| `agents/contentLibraryContext.ts` | App 4 生产流水线（v1） | O | agents/blueTeam.ts, agents/planner.ts, agents/researcher.ts | 0 | 混合 |
| `agents/index.ts` | App 4 生产流水线（v1） | — |  | 0 | 疑似死代码 |
| `agents/planner.ts` | App 4 生产流水线（v1） | O | services/pipeline.ts, agents/index.ts | 0 | 混合 |
| `agents/researcher.ts` | App 4 生产流水线（v1） | M O | modules/research-products/composition.ts, services/pipeline.ts, agents/index.ts | 0 | v2 在用 |
| `agents/workspaceResearchSources.ts` | App 4 生产流水线（v1） | M O | modules/research-products/worker.ts, agents/contentLibraryContext.ts, agents/researcher.ts | 0 | v2 在用 |
| `agents/writer.ts` | App 4 生产流水线（v1） | O | agents/index.ts | 0 | 混合 |
| `services/ai/batchProcessor.ts` | App 4 生产流水线（v1） | R O | routes/ai-processing.ts, services/ai/index.ts, services/ai/scheduler.ts | 0 | 仅旧壳 |
| `services/ai/cache.ts` | App 4 生产流水线（v1） | O | services/ai/index.ts | 0 | 混合 |
| `services/ai/feedback.ts` | App 4 生产流水线（v1） | R O | routes/ai-processing.ts, services/ai/index.ts | 0 | 仅旧壳 |
| `services/ai/index.ts` | App 4 生产流水线（v1） | — |  | 0 | 疑似死代码 |
| `services/ai/llmClient.ts` | App 4 生产流水线（v1） | O | services/ai/index.ts, services/ai/processors.ts, services/assets-ai/processors.ts | 0 | 混合 |
| `services/ai/monitoring.ts` | App 4 生产流水线（v1） | R O | routes/ai-processing.ts, services/ai/index.ts | 0 | 仅旧壳 |
| `services/ai/processors.ts` | App 4 生产流水线（v1） | O | services/ai/batchProcessor.ts, services/ai/index.ts | 0 | 混合 |
| `services/ai/prompts-v2.ts` | App 4 生产流水线（v1） | O | services/ai/index.ts | 0 | 混合 |
| `services/ai/prompts.ts` | App 4 生产流水线（v1） | O | services/ai/index.ts, services/ai/processors.ts | 0 | 混合 |
| `services/ai/scheduler.ts` | App 4 生产流水线（v1） | R O | server.ts, services/ai/index.ts | 0 | 仅旧壳 |
| `services/apiCheck.ts` | LLM 与配置 | R | server.ts | 0 | 仅旧壳 |
| `services/asset.ts` | App 4 生产流水线（v1） | R O | routes/assets.ts, services/directoryWatcher.ts | 0 | 仅旧壳 |
| `services/assetLibrary.ts` | App 4 生产流水线（v1） | — |  | 0 | 疑似死代码 |
| `services/assetService.ts` | App 4 生产流水线（v1） | M R | modules/meeting-notes/ingest/meetingNoteChannelService.ts, modules/meeting-notes/ingest/meetingNoteScheduler.ts, routes/v34-assets.ts | 0 | 混合 |
| `services/assets-ai/batchProcessor.ts` | App 4 生产流水线（v1） | R O | routes/assets-ai-processing.ts, services/assets-ai/index.ts, services/assets-ai/scheduler.ts | 0 | 仅旧壳 |
| `services/assets-ai/chunking.ts` | App 4 生产流水线（v1） | O | services/assets-ai/batchProcessor.ts, services/assets-ai/fileParser.ts, services/assets-ai/index.ts | 0 | 混合 |
| `services/assets-ai/controversyDeepAnalyzer.ts` | App 4 生产流水线（v1） | O | services/assets-ai/deepAnalysisOrchestrator.ts | 0 | 混合 |
| `services/assets-ai/deepAnalysisOrchestrator.ts` | App 4 生产流水线（v1） | O | services/assets-ai/batchProcessor.ts | 0 | 混合 |
| `services/assets-ai/embedding.ts` | App 4 生产流水线（v1） | M R O | modules/content-library/adapters/entityEmbedding.ts, modules/meeting-notes/adapters/pipeline.ts, routes/assets-ai-processing.ts | 0 | 混合 |
| `services/assets-ai/fileParser.ts` | App 4 生产流水线（v1） | O | services/assets-ai/batchProcessor.ts, services/assets-ai/index.ts | 0 | 混合 |
| `services/assets-ai/index.ts` | App 4 生产流水线（v1） | — |  | 0 | 疑似死代码 |
| `services/assets-ai/persistence.ts` | App 4 生产流水线（v1） | R O | routes/assets-ai-processing.ts, services/assets-ai/batchProcessor.ts, services/assets-ai/index.ts | 0 | 仅旧壳 |
| `services/assets-ai/processors.ts` | App 4 生产流水线（v1） | O | services/assets-ai/batchProcessor.ts, services/assets-ai/index.ts | 0 | 混合 |
| `services/assets-ai/prompts.ts` | App 4 生产流水线（v1） | O | services/assets-ai/index.ts, services/assets-ai/processors.ts | 0 | 混合 |
| `services/assets-ai/scheduler.ts` | App 4 生产流水线（v1） | R O | server.ts, services/assets-ai/index.ts | 0 | 仅旧壳 |
| `services/assets-ai/types.ts` | App 4 生产流水线（v1） | O | services/assets-ai/batchProcessor.ts, services/assets-ai/chunking.ts, services/assets-ai/controversyDeepAnalyzer.ts | 0 | 混合 |
| `services/asyncBatchRevision.ts` | App 4 生产流水线（v1） | R | routes/production.ts | 0 | 仅旧壳 |
| `services/asyncFinalize.ts` | App 4 生产流水线（v1） | R | routes/production.ts | 0 | 仅旧壳 |
| `services/auth/audit.ts` | 内核（v2） | M R | modules/meeting-notes/router.ts, routes/admin/users.ts, routes/auth.ts | 0 | 混合 |
| `services/auth/oauthGoogle.ts` | 内核（v2） | R | routes/auth.ts | 0 | 仅旧壳 |
| `services/auth/passwords.ts` | 内核（v2） | R | routes/admin/users.ts, routes/auth.ts | 0 | 仅旧壳 |
| `services/auth/personalWorkspace.ts` | 内核（v2） | R | routes/admin/users.ts, routes/auth.ts | 0 | 仅旧壳 |
| `services/auth/sessions.ts` | 内核（v2） | R O | routes/auth.ts, routes/workspaces.ts, middleware/auth.ts | 0 | 仅旧壳 |
| `services/communityCrawler.ts` | App 4 生产流水线（v1） | R | routes/communityTopics.ts | 0 | 仅旧壳 |
| `services/competitorAnalysis.ts` | App 4 生产流水线（v1） | O | services/pipeline.ts | 0 | 混合 |
| `services/complianceService.ts` | v4.0 合规 | R | routes/v40-compliance.ts | 0 | 仅旧壳 |
| `services/copilotService.ts` | v4.4 Copilot | R | routes/v44-copilot.ts | 0 | 仅旧壳 |
| `services/crossValidation.ts` | App 4 生产流水线（v1） | R | routes/production.ts | 0 | 仅旧壳 |
| `services/dataReview.ts` | App 4 生产流水线（v1） | R | routes/production.ts | 0 | 仅旧壳 |
| `services/deepResearchCollector.ts` | App 4 生产流水线（v1） | R | routes/research.ts | 0 | 仅旧壳 |
| `services/directoryWatcher.ts` | App 4 生产流水线（v1） | R | routes/assets.ts, server.ts | 0 | 仅旧壳 |
| `services/draftGenerator.ts` | App 4 生产流水线（v1） | O | services/asyncFinalize.ts, services/finalizeTask.ts | 0 | 混合 |
| `services/expert-application/decorators/calibratedConfidence.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/decorators/contradictionsSurface.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/decorators/emmIterative.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/decorators/evidenceAnchored.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/decorators/failureCheck.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/decorators/knowledgeGrounded.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/decorators/rubricAnchoredOutput.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/decorators/signatureStyle.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/decorators/trackRecordVerify.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/index.ts` | v2.0 专家 | M O | modules/content-library/ContentLibraryEngine.ts, modules/content-library/consolidation/factExtractor.ts, services/assets-ai/controversyDeepAnalyzer.ts | 0 | v2 在用 |
| `services/expert-application/meetingKindStrategyMap.ts` | v2.0 专家 | M R O | modules/meeting-notes/ingest/meetingClassifier.ts, server.ts, services/assets-ai/deepAnalysisOrchestrator.ts | 0 | 混合 |
| `services/expert-application/presets.ts` | v2.0 专家 | O | services/expert-application/index.ts | 0 | 混合 |
| `services/expert-application/registry.ts` | v2.0 专家 | O | services/expert-application/index.ts | 0 | 混合 |
| `services/expert-application/strategies/debate.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/strategies/heuristicTriggerFirst.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/strategies/mentalModelRotation.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/strategies/single.ts` | v2.0 专家 | O | services/expert-application/registry.ts | 0 | 混合 |
| `services/expert-application/types.ts` | v2.0 专家 | M O | modules/content-library/reasoning/topicAngleGenerator.ts, services/expert-application/decorators/calibratedConfidence.ts, services/expert-application/decorators/contradictionsSurface.ts | 0 | v2 在用 |
| `services/expert-library-helpers/matchExpertForTopic.ts` | v2.0 专家 | M | modules/content-library/ContentLibraryEngine.ts, modules/content-library/consolidation/factExtractor.ts | 0 | v2 在用 |
| `services/expertLibrary.ts` | v2.0 专家 | O | agents/blueTeam.ts | 0 | 混合 |
| `services/fileStorage.ts` | App 4 生产流水线（v1） | R | routes/v34-reports.ts | 0 | 仅旧壳 |
| `services/finalDraftEditor.ts` | App 4 生产流水线（v1） | R | routes/production.ts | 0 | 仅旧壳 |
| `services/finalizeTask.ts` | App 4 生产流水线（v1） | — |  | 0 | 疑似死代码 |
| `services/hotScoreScheduler.ts` | App 4 生产流水线（v1） | R | routes/v34-hot-topics.ts, server.ts | 0 | 仅旧壳 |
| `services/hotTopicService.ts` | App 4 生产流水线（v1） | R | routes/v34-hot-topics.ts | 0 | 仅旧壳 |
| `services/htmlRenderer.ts` | App 4 生产流水线（v1） | — |  | 0 | 疑似死代码 |
| `services/i18nService.ts` | v4.5 i18n | R | routes/v45-i18n.ts | 0 | 仅旧壳 |
| `services/kimi-coding.ts` | App 4 生产流水线（v1） | R O | routes/llm.ts, services/ai/llmClient.ts, services/assets-ai/embedding.ts | 0 | 仅旧壳 |
| `services/llm.ts` | LLM 与配置 | M R O | modules/expert-library/router.ts, server.ts, services/apiCheck.ts | 0 | 混合 |
| `services/meetingClassifier.ts` | App 4 生产流水线（v1） | — |  | 0 | 疑似死代码 |
| `services/meetingNoteChannel.ts` | App 4 生产流水线（v1） | R | server.ts | 0 | 仅旧壳 |
| `services/meetingNoteScheduler.ts` | App 4 生产流水线（v1） | R | server.ts | 0 | 仅旧壳 |
| `services/orchestratorService.ts` | v4.1 编排 | R | routes/v41-orchestrator.ts | 0 | 仅旧壳 |
| `services/output.ts` | App 4 生产流水线（v1） | R | routes/outputs.ts | 0 | 仅旧壳 |
| `services/pipeline.ts` | App 4 生产流水线（v1） | O | services/production.ts | 0 | 混合 |
| `services/predictionService.ts` | v4.3 预测 | R | routes/v43-prediction.ts | 0 | 仅旧壳 |
| `services/production.ts` | App 4 生产流水线（v1） | R | routes/production.ts | 0 | 仅旧壳 |
| `services/recommendation.ts` | 其他 | R | routes/recommendation.ts | 0 | 仅旧壳 |
| `services/reportParser.ts` | App 4 生产流水线（v1） | R | routes/v34-reports.ts | 0 | 仅旧壳 |
| `services/reportService.ts` | App 4 生产流水线（v1） | R O | routes/v34-reports.ts, services/reportParser.ts | 0 | 仅旧壳 |
| `services/reviewDecision.ts` | App 4 生产流水线（v1） | R | routes/production.ts | 0 | 仅旧壳 |
| `services/revisionAgent.ts` | App 4 生产流水线（v1） | O | services/asyncBatchRevision.ts | 0 | 混合 |
| `services/rssCollector.ts` | RSS | R O | routes/public-api.ts, routes/rss.ts, routes/v34-hot-topics.ts | 0 | 仅旧壳 |
| `services/sentimentAnalyzer.ts` | v2.2 情感 | R | routes/sentiment.ts | 0 | 仅旧壳 |
| `services/sequentialReview.ts` | App 4 生产流水线（v1） | R O | routes/production.ts, services/production.ts | 0 | 仅旧壳 |
| `services/sourceCredibility.ts` | App 4 生产流水线（v1） | O | services/dataReview.ts, services/production.ts, services/webSearch.ts | 0 | 混合 |
| `services/stage3Service.ts` | v4.2 Stage3 | R | routes/v42-stage3.ts | 0 | 仅旧壳 |
| `services/streamingBlueTeam.ts` | v5.x 流式 | R O | routes/streamingBlueTeam.ts, services/production.ts, services/streamingSequentialReview.ts | 0 | 仅旧壳 |
| `services/streamingDraft.ts` | v5.x 流式 | R O | routes/production.ts, services/pipeline.ts | 0 | 仅旧壳 |
| `services/streamingOutline.ts` | v5.x 流式 | R | routes/streamingOutline.ts | 0 | 仅旧壳 |
| `services/streamingRevision.ts` | v5.x 流式 | R | routes/production.ts | 0 | 仅旧壳 |
| `services/streamingSequentialReview.ts` | v5.x 流式 | R O | routes/streamingSequential.ts, services/sequentialReview.ts | 0 | 仅旧壳 |
| `services/taskArchive.ts` | App 4 生产流水线（v1） | R | routes/archive.ts | 0 | 仅旧壳 |
| `services/taxonomyService.ts` | LLM 与配置 | R | routes/taxonomy.ts, server.ts | 0 | 仅旧壳 |
| `services/topicEvaluation.ts` | App 4 生产流水线（v1） | R O | routes/production.ts, services/pipeline.ts | 0 | 仅旧壳 |
| `services/topicUnification.ts` | App 4 生产流水线（v1） | R | routes/communityTopics.ts, routes/v34-hot-topics.ts | 0 | 仅旧壳 |
| `services/translation.ts` | v4.5 i18n | — |  | 0 | 疑似死代码 |
| `services/webSearch.ts` | App 4 生产流水线（v1） | M R O | modules/content-library/router.ts, modules/research-products/publicSearch.ts, modules/research-products/worker.ts | 0 | 混合 |
| `services/zep/index.ts` | Zep | M | modules/content-library/ContentLibraryEngine.ts, modules/content-library/router.ts | 0 | v2 在用 |
| `services/zep/zepAdapter.ts` | Zep | O | services/zep/index.ts | 0 | 混合 |
| `services/zep/zepClient.ts` | Zep | M O | modules/content-library/zepSyncJob.ts, services/zep/index.ts, services/zep/zepAdapter.ts | 0 | v2 在用 |
| `services/zep/zepSync.ts` | Zep | O | services/zep/index.ts | 0 | 混合 |

**疑似死代码 8 个**：`services/ai/index.ts` `services/assetLibrary.ts` `services/assets-ai/index.ts` `services/finalizeTask.ts` `services/htmlRenderer.ts` `services/meetingClassifier.ts` `services/translation.ts` `agents/index.ts`。

## 前端页面

| 页面 | App.tsx 路由 | 调用的路由文件 |
|---|---|---|
| `pages/admin/AdminAudit.tsx` | `audit` | — |
| `pages/admin/AdminUsers.tsx` | `users` | — |
| `pages/AdminTaxonomy.tsx` | `admin/taxonomy` | — |
| `pages/AITaskRecommendations.tsx` | `ai-task-recommendations` | — |
| `pages/AssetDetail.tsx` | `:id` | routes/ai-processing.ts, routes/assets-ai-processing.ts |
| `pages/Assets.tsx` | **未挂 App.tsx（原型）** | routes/assets.ts |
| `pages/AssetsLayout.tsx` | `assets` | — |
| `pages/Bindings.tsx` | `bindings` | — |
| `pages/Compliance.tsx` | `compliance` | — |
| `pages/ContentLibrary.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/ContentLibraryBatchOps.tsx` | `batch-ops` | routes/ai-processing.ts, routes/assets-ai-processing.ts, routes/assets.ts |
| `pages/ContentLibraryBeliefs.tsx` | `beliefs` | — |
| `pages/ContentLibraryCards.tsx` | `cards` | — |
| `pages/ContentLibraryConsensus.tsx` | `consensus` | — |
| `pages/ContentLibraryContradictions.tsx` | `contradictions` | — |
| `pages/ContentLibraryCrossDomain.tsx` | `cross-domain` | — |
| `pages/ContentLibraryDelta.tsx` | `delta` | — |
| `pages/ContentLibraryEntities.tsx` | `entities` | — |
| `pages/ContentLibraryFacts.tsx` | `facts` | — |
| `pages/ContentLibraryFreshness.tsx` | `freshness` | — |
| `pages/ContentLibraryMaterials.tsx` | `materials` | — |
| `pages/ContentLibraryPipeline.tsx` | `pipeline` | — |
| `pages/ContentLibrarySynthesis.tsx` | `synthesis` | — |
| `pages/ContentLibraryTopics.tsx` | `topics` | — |
| `pages/ContentLibraryTrends.tsx` | `trends` | — |
| `pages/ContentLibraryWiki.tsx` | `wiki` | — |
| `pages/CopilotChat.tsx` | `copilot` | — |
| `pages/Dashboard.tsx` | `dashboard` | — |
| `pages/ExpertAdmin.tsx` | `expert-admin/:expertId` | — |
| `pages/ExpertChat.tsx` | `expert-chat` | — |
| `pages/ExpertComparison.tsx` | `expert-comparison` | — |
| `pages/ExpertDebate.tsx` | `expert-debate` | — |
| `pages/ExpertDebateDetail.tsx` | `expert-debate/:id` | — |
| `pages/ExpertKnowledgeGraph.tsx` | `expert-knowledge-graph` | — |
| `pages/ExpertLibrary.tsx` | `expert-library` | — |
| `pages/ExpertLibraryPanorama.tsx` | `expert-panorama` | — |
| `pages/ExpertNetwork.tsx` | `expert-network` | — |
| `pages/Experts.tsx` | `experts` | — |
| `pages/ExpertScheduling.tsx` | `expert-scheduling` | — |
| `pages/HiddenTasks.tsx` | `archive/hidden` | — |
| `pages/HotTopicDetail.tsx` | `hot-topics/:id` | — |
| `pages/HotTopicInsights.tsx` | `hot-topics/insights` | — |
| `pages/HotTopics.tsx` | `hot-topics` | — |
| `pages/I18nManager.tsx` | `i18n` | — |
| `pages/LangGraphTaskDetail.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/LangGraphTasks.tsx` | `lg-tasks` | — |
| `pages/lg-task-detail/LGOverviewTab.tsx` | `overview` | — |
| `pages/lg-task-detail/LGPlanningTab.tsx` | `planning` | — |
| `pages/lg-task-detail/LGPortalTab.tsx` | `portal` | — |
| `pages/lg-task-detail/LGQualityTab.tsx` | `quality` | — |
| `pages/lg-task-detail/LGResearchTab.tsx` | `research` | — |
| `pages/lg-task-detail/LGReviewsTab.tsx` | `reviews` | — |
| `pages/lg-task-detail/LGWritingTab.tsx` | `writing` | — |
| `pages/LGTaskDetailLayout.tsx` | `lg-tasks/:threadId` | — |
| `pages/Login.tsx` | `/login` | routes/auth.ts |
| `pages/MeetingNoteSources.tsx` | `meeting-note-sources` | — |
| `pages/MentalModels.tsx` | `mental-models` | — |
| `pages/Notifications.tsx` | `notifications` | — |
| `pages/Orchestrator.tsx` | `orchestrator` | — |
| `pages/PopularAssets.tsx` | `popular` | — |
| `pages/portal/LayoutCadence.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/portal/LayoutCommand.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/portal/LayoutDossier.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/portal/LayoutSpine.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/portal/PortalArtwork.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/portal/PortalCommandPalette.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/portal/PortalHome.tsx` | `/` | — |
| `pages/Prediction.tsx` | `prediction` | — |
| `pages/QualityDashboard.tsx` | `quality-dashboard` | — |
| `pages/RecycleBin.tsx` | `archive/recycle-bin` | — |
| `pages/ReportCompare.tsx` | `reports/compare` | — |
| `pages/ReportDetail.tsx` | `reports/:id` | — |
| `pages/Reports.tsx` | `reports` | — |
| `pages/RSSAssets.tsx` | `rss` | — |
| `pages/RSSItems.tsx` | `rss-items` | — |
| `pages/RSSSources.tsx` | `rss-sources` | — |
| `pages/sentiment/AlertsGrid.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/sentiment/KeywordCloud.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/sentiment/KpiStrip.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/sentiment/MSIGauge.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/sentiment/SentimentList.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/sentiment/SentimentTrendChart.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/sentiment/TextAnalyzer.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/sentiment/TopicHeatmap.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/SentimentAnalysis.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/Settings.tsx` | `settings` | — |
| `pages/settings/WorkspaceDetail.tsx` | `settings/workspaces/:id` | — |
| `pages/settings/WorkspaceList.tsx` | `settings/workspaces` | — |
| `pages/Stage3Editor.tsx` | `tasks/:id/edit` | — |
| `pages/task-detail/OverviewTab.tsx` | `overview` | — |
| `pages/task-detail/PlanningTab.tsx` | `planning` | — |
| `pages/task-detail/PortalTab.tsx` | `portal` | — |
| `pages/task-detail/QualityTab.tsx` | `quality` | — |
| `pages/task-detail/ResearchTab.tsx` | `research` | — |
| `pages/task-detail/ReviewsTab.tsx` | `reviews` | — |
| `pages/task-detail/WritingTab.tsx` | `writing` | — |
| `pages/TaskDetail.tsx` | **未挂 App.tsx（原型）** | — |
| `pages/TaskDetailLayout.tsx` | `tasks/:id` | routes/production.ts |
| `pages/Tasks.tsx` | `tasks` | — |
| `prototype/meeting/_atoms.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/_axisShared.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/_meetingPicker.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/_mockToggle.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/_placeholder.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/_scopeContext.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/AxisKnowledge.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/AxisMeta.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/AxisPeople.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/AxisProjects.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/AxisRegeneratePanel.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/AxisVersionPanel.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/EntityMergeReview.tsx` | `review/merges` | — |
| `prototype/meeting/GenerationCenter.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/ImportConfirm.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/Library.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/LongitudinalView.tsx` | `longitudinal` | — |
| `prototype/meeting/MeetingChatDrawer.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/MeetingDetailShell.tsx` | `/meeting/:id` | — |
| `prototype/meeting/MeetingShell.tsx` | `/meeting` | — |
| `prototype/meeting/MeetingToday.tsx` | `today` | — |
| `prototype/meeting/NewMeeting.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/ParticipantMergeModal.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/PeopleDedupeReview.tsx` | `review/people-dedupe` | — |
| `prototype/meeting/PeopleRoster.tsx` | `people-roster` | — |
| `prototype/meeting/PersonLLMProfileModal.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/RelationReview.tsx` | `review/relations` | — |
| `prototype/meeting/ScopeExpertConfig.tsx` | `scopes` | — |
| `prototype/meeting/SharedMeetingDetailShell.tsx` | `/meeting/shared/:token/detail` | — |
| `prototype/meeting/SharedMeetingPage.tsx` | `/meeting/shared/:token` | — |
| `prototype/meeting/StrategiesPanel.tsx` | `strategies` | — |
| `prototype/meeting/TensionSourceEvidence.tsx` | **未挂 App.tsx（原型）** | — |
| `prototype/meeting/UnresolvedReview.tsx` | `review/unresolved` | — |
| `prototype/meeting/VariantEditorial.tsx` | `a` | — |
| `prototype/meeting/VariantThreads.tsx` | `c` | — |
| `prototype/meeting/VariantWorkbench.tsx` | `b` | — |

共 135 个页面，其中 39 个未挂在 App.tsx（`prototype/` 未扶正或已死）。
