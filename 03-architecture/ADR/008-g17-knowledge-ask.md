# ADR-008 G17 · 知识库复用「问」基础设施

2026-12-19，基线 `f49a955e`，独立分支 `feat/adr008-g17-ask`。延续 [G13 自由视角与 AI 访谈](008-g13-angle-stories.md)、[G14/G15 索引规划](008-g15-index-quality.md) 与 [G16 故事线阅读质量](008-g16-reading-quality.md)。

## 改动摘要

1. **统一知识库「问」外发辅助（`api/src/modules/content-library/routes/knowledgeAsk.ts`）**
   - 抽取 `passAskEgress`（去重来源、统一按 `secret` 申报、要求人工确认并校验审计记录）、`askOnce`、`askFailure`、`BUSY_MESSAGE` 与 `streamAsk`（SSE 帧格式与会议「问」一致，客户端断开时中止）。
   - 迁入现有三处调用方：`readingReview.ts`、`angleStoryActions.ts`、`indexPlans.ts`，消除重复外发与 SSE 代码。

2. **修复跨会议引用链接（`webapp/src/apps/meeting/ask/askCitations.ts` 与 `MeetingAskDrawer.tsx`）**
   - `linkAskCitations` 支持把 `材料 #序号` / `证据 #序号`（含 `[材料 #n]`）替换为受限站内绝对路径链接（拒绝外链、`//` 与未知序号，不二次改写现成 Markdown 链接）；`meetingId` 为空时不再生成 `/meeting//c?...` 坏链接。
   - `MeetingAskDrawer` 访谈模式支持自定义标题/占位符、可选 `onPreview`（只读场景隐藏预览按钮）以及 Markdown 引用渲染。
   - `AngleActions` 接通 `citation`（仅在 UI 控制面返回，不进入 LLM `stdin`），自由视角访谈材料和回复中的 `材料 #序号` 可跳回原会议发言。

3. **单条证据行接入会议版「问」（零后端新增接口）**
   - 新增 `KnowledgeEvidenceAskProvider` + 按需懒加载的 `KnowledgeEvidenceAskHost`，保持 `/kb` 首屏脚本预算（`149,208` bytes gzip，低于 `200,000`）。
   - `EvidenceAskButton` 接入 `StorylineBoard` 证据行、`BusinessBrief` 摘要项和 `StorylineReader` 的 `StorylineEvidence` 列表（作为 `<Link>` 兄弟节点，避免嵌套交互）。
   - `storylineDetail.ts` 为成员补齐可选 `meetingId` 与 `turn`。
   - 修复 `useAskStream.ts` 与 `MeetingAskProvider.tsx` 的 Bearer 鉴权头与首次挂载重置竞态。

4. **普通故事线只读「问这条线」**
   - 新增 `api/src/modules/content-library/storylines/storylineAsk.ts` 与 `routes/storylineAsk.ts`（挂在 `views.ts`）：
     - `GET /storylines/:id/ask-context`：零 LLM/零外发，返回编号材料预览、推荐问题、版本摘要与 ViewMeta。
     - `POST /storylines/:id/ask`：个人身份校验、`confirmed: true`、版本核对（409）、材料与历史预算（60 条 / 单条 240 字 / 24 条历史 / `stdin` ≤ 110,000）、外发门禁与审计，流式返回只读回答。LLM `stdin` 不包含 `meetingId`、来源 ID 或故事线键。
   - 前端 `StorylineAsk.tsx` 默认折叠且懒加载 `/ask-context`，经人工勾选确认后才可提问或点击推荐问题；`IndexPlanReview` 预览阅读器传入 `hideAsk`。

## 验收与限制

- API 类型检查与 Scope 实验类型检查通过。
- API 单测 **534 个文件 / 4,889 项通过**（含 `module-contracts.test.ts`、`layering.test.ts`、新增 `knowledge-ask.test.ts` 6 项与 `storyline-ask.test.ts` 5 项）。
- Scope 实验单测 **43 个文件 / 632 项通过**。
- Web 测试 **134 个文件 / 863 项通过**（含新增 `knowledge-ask.test.tsx` 2 项与 `meeting-ask.test.tsx` 扩展）。
- Web `npm run build`（`tsc -b && vite build`）通过，保留 Vite 大分块提示。
- Web `npm run check:entry` 通过：`/meeting/today` `169,020` bytes gzip，`/kb` `149,208` bytes gzip（均低于 `200,000`）。
- 本次未向外部模型发送真实会议材料；当前环境无本地 Docker/PostgreSQL，未运行 `test:integration`。
