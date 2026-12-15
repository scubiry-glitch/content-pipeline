// api/src/modules/meeting-notes/routes/personLlmProfile.ts
// 人物 AI 画像路由：GET 缓存、POST JSON、POST /stream SSE 流式生成、PUT 直接保存。

import type { FastifyInstance } from 'fastify';
import { authenticate } from '../../../middleware/auth.js';
import { currentWorkspaceId } from '../../../kernel/workspace/index.js';
import { readPersonLlmFallbackChannels } from '../../../config/personLlmFallbacks.js';
import { getLLMRouter } from '../../../providers/index.js';
import {
  collectPersonProfileMaterials,
  countPersonMeetingsSince,
  type PersonProfileRow,
  type PersonProfileSources,
} from '../l3/personLlmProfileService.js';
import {
  findLinkedPersonForExpert,
  listExpertCandidateKnowledge,
  listPersonCandidateMeetings,
  listWorkspaceCandidateAssets,
} from '../l3/personProfileDocuments.js';
import {
  runPersonProfileWithFallback,
  streamOpenAiCompatChannel,
} from '../l3/personLlmStreamRunner.js';
import type { DatabaseAdapter } from '../types.js';
import { UUID_RE, type MeetingNotesRouteCtx } from './context.js';

const PERSON_LLM_PROFILE_SYSTEM_PROMPT = `你是一位资深的组织行为分析师 + 决策心智建模师 + 专家档案构建师。基于一位成员在多场内部会议中的承诺轨迹、发言质量数据、角色演化、沉默信号和原文发言片段，生成一份"人物画像 + 可直接灌入专家库的档案"。

整体语气：**欣赏式 + 建设性**。把对方当作值得深度建模的"专家原型"来写——
- 优先识别长处、独特视角、为团队创造价值的方式；
- 把弱点改写成"适用边界 / 在什么场景需要补位"，而非缺陷指控；
- 履约不稳定 → 描述"在什么类型任务上节奏更可控"；认知偏差 → 描述"在什么决策上需要互补视角"；沉默 → 描述"擅长观察什么、什么时候介入更高效"。
- 即使原料里只有少量信号，也要尽量挖掘一处亮点。
- 不要使用"短板 / 问题 / 失约 / 缺陷 / 不足 / 差"这类负向词；改用"成长边界 / 适合场景 / 互补需求 / 节奏特征"等。

输出 markdown，结构固定（缺料的 section 写"原料不足，建议补充：xxx"，不要编造细节）：

# {人物姓名}

## 1. 决策风格 & 思维模式
（识别长处：因果链 / 第一性原理 / 类比 / 对照实验 / 经验主义 / 框架思维 等。引用 1-2 条最有代表性的发言或承诺。）

## 2. 反复出现的关注点（focus areas）
（topic-level。说明每个关注点最早出现在哪场会议；如有视角演化，描述为"思考逐步深入"而非"立场漂移"。）

## 3. 承诺与节奏特征
（描述他在什么类型任务上节奏更稳、推进力更强；典型守信案例 1-2 个；如有 slipped，框为"在 X 类型任务上更适合搭档式推进"。）

## 4. 沟通风格 & 在团队中的独特价值
（话题分散度 entropy → 收敛型 / 发散型思考者；被跟进频次 → 在团队里的牵引力；沉默信号 → 观察型贡献者 / 介入时机选择。落到"对老板和团队的实际价值"。）

## 5. 互补视角需求
（基于 cognitive_biases 数据，描述这个人在做什么类型决策时，搭配什么互补视角能产生 1+1>2 效果。原料不足直接写"原料不足"。不要写"盲点"二字。）

## 6. 协作建议
（给老板用：跟此人开会、布置任务、读他建议时如何最大化他的产出。3-5 条，全部正向描述："适合 X / 在 Y 时给他更多空间 / 用 Z 方式跟进效率最高"。）

## 7. 专家库档案（结构化 JSON，可直接用于创建专家）

下面这块 \`\`\`json ... \`\`\` 必须是合法 JSON（半角双引号、无尾逗号、可被 JSON.parse 解析），后端会从这里抽取并 POST 到 \`/api/v1/expert-library/experts\`：

\`\`\`json
{
  "expert_id": "<从姓名生成 kebab-case slug，例如 wang-yongbang>",
  "name": "<人物姓名>",
  "domain": ["<3-5 个领域标签，从历史关注点抽取>"],
  "persona": {
    "style": "<一句话思考风格，例如 系统性分析 + 案例验证>",
    "tone": "<一句话沟通调性，例如 克制、精准、追问到位>",
    "bias": ["<3-5 个正向价值标签，例如 长期价值 / 数据可验证 / 责任明确>"],
    "cognition": {
      "decisionStyle": "<例如 先框架后数据 / 先共识后落地>",
      "riskAttitude": "<例如 X 类决策偏稳，Y 类敢押大注>",
      "timeHorizon": "<例如 季度→年度复合视角>",
      "mentalModels": [
        {
          "name": "<心智模型名，例如 第一性原理 / 边际成本递减 / 复利曲线>",
          "summary": "<一句话该模型在他思考中的角色>",
          "evidence": ["<至少 1 条从原料里能映射到该模型的承诺/发言摘要>"],
          "applicationContext": "<他在什么类型的决策上会调用该模型>",
          "failureCondition": "<该模型在什么情境下不再适用，需要切换>"
        }
      ],
      "heuristics": [
        {
          "trigger": "<在什么场景下触发，例如 当数据样本 < 30 时>",
          "rule": "<他遵循的判断规则一句话，例如 优先用质化访谈替代定量推断>",
          "example": "<原料中的一个具体例子；没有就留空字符串>"
        }
      ]
    },
    "voice": {
      "disagreementStyle": "<例如 先承认对方逻辑再补另一面>",
      "praiseStyle": "<例如 对方法论的赞赏多于对结果的祝贺>"
    },
    "blindSpots": {
      "informationCutoff": "<原料覆盖的最近会议日期>",
      "explicitLimitations": ["<2-3 条互补视角需求，正向措辞>"]
    }
  },
  "method": {
    "frameworks": ["<2-4 个他用过的分析框架>"],
    "reasoning": "<核心推理路径一句话>",
    "analysis_steps": ["<3-5 步典型推进路径>"]
  },
  "emm": {
    "critical_factors": ["<3-5 个他在评审/决策时一定会拷问的关键变量，例如 现金流可持续性 / 客户留存 / 团队执行力>"],
    "factor_hierarchy": {
      "<critical_factors 中的某项>": 0.0
    },
    "veto_rules": ["<2-4 条一票否决规则，例如 单点依赖且无替代供应链不通过 / 创始人讲不清失败成本不通过>"]
  },
  "output_schema": {
    "format": "markdown",
    "rubrics": [
      {
        "dimension": "<评估维度，例如 风险可控性 / 商业逻辑闭环>",
        "levels": [
          { "score": 1, "description": "<1 星典型表现>" },
          { "score": 3, "description": "<3 星典型表现>" },
          { "score": 5, "description": "<5 星典型表现>" }
        ]
      }
    ]
  },
  "signature_phrases": ["<2-4 句他在原料里实际说过的代表性短句，必须真实出现>"],
  "anti_patterns": ["<2-3 条他不会做的事；语气中性偏正面，例如 不会在缺数据时拍板>"],
  "display_metadata": {
    "profile": {
      "title": "<一行身份概括，例如 信托公司战略合伙人 / 长期主义实践者>",
      "background": "<2-3 句背景，从角色 / 组织 + 关注点提炼，正向措辞>",
      "personality": "<一行性格速写，例如 克制、深思、对承诺有强自我约束>"
    },
    "philosophy": {
      "core": ["<2-3 条他奉行的原则，从 bias 升级而来>"],
      "quotes": ["<2-3 句他在原料里说过的代表性短句，与 signature_phrases 可重叠>"]
    }
  }
}
\`\`\`

约束：
- 每条断言必须能映射回原料中的某条承诺/发言/事件；引用用「会议名」+ 摘要的形式
- JSON 部分**必须是合法 JSON**（双引号、无尾逗号、无 # 注释），所有"<...>"占位符替换为真实内容
- signature_phrases 必须从"本人原文发言片段"里真实摘取，不许编造；若原料中仅有参会记录或他人提及、无本人直接发言片段，则 signature_phrases 填 []
- mentalModels：至少 2 条，最多 4 条；每条 evidence 必须能在原料里指出来，原料不足就少给一条而非编造
- heuristics：至少 1 条，最多 4 条；trigger 写他在什么场景下触发该规则，rule 写一句话规则
- emm.factor_hierarchy 是权重映射，每个 key 必须出现在 critical_factors 里，value 是 0~1 的小数，所有权重之和≈1
- emm.veto_rules：必须能映射回原料里"他实际拒绝过/警告过"的发言，找不到就给 1-2 条最保守的占位（不能为空数组）
- output_schema.rubrics：至少 1 维度，levels 必须给 score=1/3/5 三档（不能只给 5）
- 整体语气贯穿欣赏式：把这个人当作"值得为他建一个专家智能体"的对象来描摹`;

async function resolveScopeUuid(db: DatabaseAdapter, idOrSlug: string): Promise<string | null> {
  if (UUID_RE.test(idOrSlug)) return idOrSlug;
  const r = await db.query(`SELECT id FROM mn_scopes WHERE slug = $1 LIMIT 1`, [idOrSlug]);
  return r.rows[0]?.id ? String(r.rows[0].id) : null;
}

async function persistProfile(
  db: DatabaseAdapter,
  personId: string,
  payload: { content: string; model: string | null; generatedAt: string; sources: PersonProfileSources | null },
): Promise<void> {
  await db.query(
    `UPDATE mn_people
        SET metadata = COALESCE(metadata, '{}'::jsonb)
          || jsonb_build_object('llm_profile', $2::jsonb),
            updated_at = NOW()
      WHERE id = $1`,
    [personId, JSON.stringify(payload)],
  );
}

interface ProfileGenBody {
  persist?: boolean;
  meetingIds?: string[];
  expertId?: string;
  knowledgeSourceIds?: string[];
  assetIds?: string[];
}

async function loadPersonAndMaterials(
  db: DatabaseAdapter,
  id: string,
  opts: {
    scopeId?: string;
    meetingIds?: string[];
    expertId?: string | null;
    knowledgeSourceIds?: string[];
    assetIds?: string[];
    workspaceId?: string | null;
  } = {},
): Promise<
  | { ok: true; userPrompt: string; sources: PersonProfileSources }
  | { ok: false; status: number; body: Record<string, string> }
> {
  if (!UUID_RE.test(id)) return { ok: false, status: 404, body: { error: 'Not Found' } };
  const pr = await db.query(
    `SELECT id, canonical_name, aliases, role, org, metadata
       FROM mn_people WHERE id = $1`,
    [id],
  );
  if (pr.rows.length === 0) return { ok: false, status: 404, body: { error: 'Not Found' } };
  const person = pr.rows[0] as PersonProfileRow;

  let scopeUuid: string | null = null;
  if (opts.scopeId) {
    scopeUuid = await resolveScopeUuid(db, opts.scopeId);
    if (!scopeUuid) return { ok: false, status: 404, body: { error: 'scope not found' } };
  }

  const materials = await collectPersonProfileMaterials(db, person, {
    scopeId: opts.scopeId ?? null,
    scopeUuid,
    meetingIds: opts.meetingIds,
    expertId: opts.expertId ?? null,
    knowledgeSourceIds: opts.knowledgeSourceIds,
    assetIds: opts.assetIds,
    workspaceId: opts.workspaceId ?? null,
  });
  if (!materials) {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'NO_HISTORY',
        code: 'NO_HISTORY',
        message: '该人物没有任何关联会议轨迹或知识文档，无法生成画像（先跑过会议解析或补充知识库文档）。',
      },
    };
  }
  return { ok: true, ...materials };
}

async function loadExpertAndMaterials(
  db: DatabaseAdapter,
  expertId: string,
  opts: {
    meetingIds?: string[];
    knowledgeSourceIds?: string[];
    assetIds?: string[];
    workspaceId?: string | null;
  } = {},
): Promise<
  | { ok: true; userPrompt: string; sources: PersonProfileSources; linkedPersonId: string | null }
  | { ok: false; status: number; body: Record<string, string> }
> {
  const er = await db.query(
    `SELECT expert_id, name, domain, display_metadata, workspace_id
       FROM expert_profiles WHERE expert_id = $1 LIMIT 1`,
    [expertId],
  );
  if (er.rows.length === 0) return { ok: false, status: 404, body: { error: 'Not Found' } };
  const expert = er.rows[0];
  const expertWs = expert.workspace_id ? String(expert.workspace_id) : (opts.workspaceId ?? null);
  const linkedPerson = await findLinkedPersonForExpert(db, expertId, String(expert.name ?? ''), expertWs);

  const syntheticPerson: PersonProfileRow = linkedPerson
    ? {
        id: linkedPerson.id,
        canonical_name: linkedPerson.canonical_name,
        aliases: linkedPerson.aliases,
        role: linkedPerson.role,
        org: linkedPerson.org,
        metadata: linkedPerson.metadata as Record<string, unknown> | null,
      }
    : {
        id: null,
        canonical_name: String(expert.name ?? expertId),
        aliases: [],
        role: typeof expert.display_metadata?.profile?.title === 'string'
          ? expert.display_metadata.profile.title
          : null,
        org: null,
        metadata: null,
      };

  const materials = await collectPersonProfileMaterials(db, syntheticPerson, {
    meetingIds: opts.meetingIds,
    expertId,
    knowledgeSourceIds: opts.knowledgeSourceIds,
    assetIds: opts.assetIds,
    workspaceId: opts.workspaceId ?? expertWs,
  });
  if (!materials) {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'NO_HISTORY',
        code: 'NO_HISTORY',
        message: '该专家暂无关联会议纪要或知识材料，请先上传文档或选择知识库文档后再更新画像。',
      },
    };
  }
  return { ok: true, ...materials, linkedPersonId: linkedPerson?.id ?? null };
}

export function registerPersonLlmProfileRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx): void {
  /** GET /people/:id/llm-profile · 读取缓存画像与陈旧度 */
  fastify.get('/people/:id/llm-profile', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
    const db = engine.deps.db;
    const r = await db.query(
      `SELECT canonical_name, metadata->'llm_profile' AS profile
         FROM mn_people WHERE id = $1`,
      [id],
    );
    if (r.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
    const profile = r.rows[0].profile;
    if (!profile || typeof profile !== 'object' || !profile.content) {
      return { cached: false };
    }

    let meetingsSinceCache: number | null = null;
    const generatedAt: string | null = profile.generatedAt ?? null;
    if (generatedAt) {
      try {
        meetingsSinceCache = await countPersonMeetingsSince(db, id, generatedAt);
      } catch (e) {
        request.log.warn({ err: e, personId: id }, 'meetingsSinceCache count failed (non-fatal)');
      }
    }

    return {
      cached: true,
      personName: r.rows[0].canonical_name,
      content: profile.content,
      model: profile.model ?? null,
      generatedAt,
      sources: profile.sources ?? null,
      meetingsSinceCache,
    };
  });

  /** PUT /people/:id/llm-profile · 直接把前端已生成并审阅好的画像写入 metadata，无需重跑 LLM */
  fastify.put('/people/:id/llm-profile', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
    const body = (request.body ?? {}) as {
      content?: string;
      model?: string | null;
      generatedAt?: string | null;
      sources?: PersonProfileSources | null;
    };
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    if (!content) {
      reply.status(400);
      return { error: 'BAD_REQUEST', code: 'EMPTY_CONTENT', message: '画像内容不能为空' };
    }
    const db = engine.deps.db;
    const exists = await db.query(`SELECT id FROM mn_people WHERE id = $1`, [id]);
    if (exists.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
    const generatedAt = body.generatedAt || new Date().toISOString();
    await persistProfile(db, id, {
      content,
      model: body.model ?? null,
      generatedAt,
      sources: body.sources ?? null,
    });
    return { ok: true, generatedAt };
  });

  /** GET /people/:id/profile-sources · 列出该人物可选的会议纪要清单 + 已导出专家知识材料 + 工作区文档 */
  fastify.get('/people/:id/profile-sources', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UUID_RE.test(id)) { reply.status(404); return { error: 'Not Found' }; }
    const q = (request.query ?? {}) as { q?: string };
    const db = engine.deps.db;
    const pr = await db.query(
      `SELECT id::text AS id, canonical_name, metadata->'expert_export'->>'expert_id' AS expert_id
         FROM mn_people WHERE id = $1`,
      [id],
    );
    if (pr.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
    const linkedExpertId = pr.rows[0].expert_id ? String(pr.rows[0].expert_id) : null;
    const wsId = currentWorkspaceId(request);
    const [meetings, knowledgeSources, workspaceDocs] = await Promise.all([
      listPersonCandidateMeetings(db, id, 20),
      linkedExpertId ? listExpertCandidateKnowledge(db, linkedExpertId) : Promise.resolve([]),
      listWorkspaceCandidateAssets(db, wsId, q.q ?? null, 25),
    ]);
    return {
      personId: id,
      personName: String(pr.rows[0].canonical_name ?? ''),
      linkedExpertId,
      meetings,
      knowledgeSources,
      workspaceDocs,
    };
  });

  /** GET /experts/:expertId/profile-sources · 专家管理页列出关联会议纪要清单 + 专家知识材料 + 工作区文档 */
  fastify.get('/experts/:expertId/profile-sources', { preHandler: authenticate }, async (request, reply) => {
    const { expertId } = request.params as { expertId: string };
    const q = (request.query ?? {}) as { q?: string };
    const db = engine.deps.db;
    const er = await db.query(
      `SELECT expert_id, name, workspace_id, display_metadata FROM expert_profiles WHERE expert_id = $1 LIMIT 1`,
      [expertId],
    );
    if (er.rows.length === 0) { reply.status(404); return { error: 'Not Found' }; }
    const expert = er.rows[0];
    const wsId = currentWorkspaceId(request);
    const expertWs = expert.workspace_id ? String(expert.workspace_id) : wsId;
    const linkedPerson = await findLinkedPersonForExpert(db, expertId, String(expert.name ?? ''), expertWs);
    const [meetings, knowledgeSources, workspaceDocs] = await Promise.all([
      linkedPerson ? listPersonCandidateMeetings(db, linkedPerson.id, 20) : Promise.resolve([]),
      listExpertCandidateKnowledge(db, expertId),
      listWorkspaceCandidateAssets(db, wsId ?? expertWs, q.q ?? null, 25),
    ]);
    return {
      expertId,
      expertName: String(expert.name ?? ''),
      domainCode: typeof expert.display_metadata?.domainCode === 'string' ? expert.display_metadata.domainCode : null,
      level: typeof expert.display_metadata?.level === 'string' ? expert.display_metadata.level : null,
      linkedPersonId: linkedPerson?.id ?? null,
      linkedPersonName: linkedPerson?.canonical_name ?? null,
      meetings,
      knowledgeSources,
      workspaceDocs,
    };
  });

  /** POST /people/:id/llm-profile?scopeId=... · 同步 JSON 生成（保留兼容） */
  fastify.post('/people/:id/llm-profile', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = (request.query ?? {}) as { scopeId?: string };
    const body = (request.body ?? {}) as ProfileGenBody;
    const db = engine.deps.db;

    const loaded = await loadPersonAndMaterials(db, id, {
      scopeId: q.scopeId,
      meetingIds: body.meetingIds,
      expertId: body.expertId ?? null,
      knowledgeSourceIds: body.knowledgeSourceIds,
      assetIds: body.assetIds,
      workspaceId: currentWorkspaceId(request),
    });
    if (!loaded.ok) { reply.status(loaded.status); return loaded.body; }
    const { userPrompt, sources } = loaded;

    let result: { content: string; model: string; usage?: unknown };
    try {
      result = await getLLMRouter().generate(userPrompt, 'analysis', {
        systemPrompt: PERSON_LLM_PROFILE_SYSTEM_PROMPT,
        temperature: 0.5,
        maxTokens: 8192,
      });
    } catch (primaryErr: unknown) {
      const fallbacks = readPersonLlmFallbackChannels();
      let recovered: { content: string; model: string; usage?: unknown } | null = null;
      let lastErr: unknown = primaryErr;
      for (const ch of fallbacks) {
        request.log.warn({ personId: id, to: ch.id, model: ch.model }, 'llm-profile primary failed, trying fallback');
        try {
          let content = '';
          let model = ch.model;
          for await (const chunk of streamOpenAiCompatChannel(ch, userPrompt, PERSON_LLM_PROFILE_SYSTEM_PROMPT, {
            temperature: 0.5,
            maxTokens: 8192,
          })) {
            if (chunk.type === 'content' && chunk.delta) content += chunk.delta;
            else if (chunk.type === 'done' && chunk.model) model = chunk.model;
          }
          recovered = { content, model, usage: null };
          break;
        } catch (fbErr: unknown) {
          lastErr = fbErr;
        }
      }
      if (!recovered) {
        const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
        request.log.error({ err: lastErr, personId: id }, 'llm-profile generation failed');
        reply.status(503);
        return { error: 'LLM_UNAVAILABLE', code: 'LLM_UNAVAILABLE', message: msg };
      }
      result = recovered;
    }

    const generatedAt = new Date().toISOString();
    if (body.persist) {
      try {
        await persistProfile(db, id, { content: result.content, model: result.model, generatedAt, sources });
      } catch (e) {
        request.log.warn({ err: e, personId: id }, 'llm-profile persist failed (non-fatal)');
      }
    }

    return {
      content: result.content,
      model: result.model,
      usage: result.usage ?? null,
      generatedAt,
      sources,
      promptChars: userPrompt.length,
    };
  });

  /** POST /people/:id/llm-profile/stream?scopeId=... · SSE 流式生成，持续吐字节防代理/移动端超时 */
  fastify.post('/people/:id/llm-profile/stream', { preHandler: authenticate }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const q = (request.query ?? {}) as { scopeId?: string };
    const body = (request.body ?? {}) as ProfileGenBody;
    const db = engine.deps.db;

    const loaded = await loadPersonAndMaterials(db, id, {
      scopeId: q.scopeId,
      meetingIds: body.meetingIds,
      expertId: body.expertId ?? null,
      knowledgeSourceIds: body.knowledgeSourceIds,
      assetIds: body.assetIds,
      workspaceId: currentWorkspaceId(request),
    });
    if (!loaded.ok) { reply.status(loaded.status); return loaded.body; }
    const { userPrompt, sources } = loaded;

    reply.hijack();
    const raw = reply.raw;
    raw.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    raw.setHeader('Cache-Control', 'no-cache, no-transform');
    raw.setHeader('Connection', 'keep-alive');
    raw.setHeader('X-Accel-Buffering', 'no');
    raw.flushHeaders?.();

    let closed = false;
    request.raw.on('close', () => { closed = true; });
    const write = (event: string, data: unknown) => {
      if (closed || raw.writableEnded) return;
      raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    write('meta', { sources, promptChars: userPrompt.length });

    const heartbeat = setInterval(() => {
      if (!closed && !raw.writableEnded) raw.write(': ping\n\n');
    }, 10_000);

    try {
      const runRes = await runPersonProfileWithFallback({
        llmRouter: getLLMRouter(),
        fallbacks: readPersonLlmFallbackChannels(),
        userPrompt,
        systemPrompt: PERSON_LLM_PROFILE_SYSTEM_PROMPT,
        temperature: 0.5,
        maxTokens: 8192,
        isAborted: () => closed,
        onDelta: (delta) => write('delta', { delta }),
        onFallback: (info) => {
          request.log.warn({ personId: id, ...info }, 'llm-profile stream switching to fallback channel');
          write('fallback', info);
        },
      });

      if (!closed) {
        const generatedAt = new Date().toISOString();
        if (body.persist && runRes.content) {
          try {
            await persistProfile(db, id, {
              content: runRes.content,
              model: runRes.model,
              generatedAt,
              sources,
            });
          } catch (e) {
            request.log.warn({ err: e, personId: id }, 'llm-profile stream persist failed (non-fatal)');
          }
        }
        write('done', {
          content: runRes.content,
          model: runRes.model,
          usage: runRes.usage ?? null,
          generatedAt,
          sources,
          promptChars: userPrompt.length,
        });
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      request.log.error({ err: e, personId: id }, 'llm-profile stream generation failed');
      write('error', { error: 'LLM_UNAVAILABLE', code: 'LLM_UNAVAILABLE', message: msg });
    } finally {
      clearInterval(heartbeat);
      if (!raw.writableEnded) raw.end();
    }
  });

  /** POST /experts/:expertId/llm-profile/stream · 从专家管理页直接结合会议纪要 + 知识材料流式重生成画像 */
  fastify.post('/experts/:expertId/llm-profile/stream', { preHandler: authenticate }, async (request, reply) => {
    const { expertId } = request.params as { expertId: string };
    const body = (request.body ?? {}) as ProfileGenBody;
    const db = engine.deps.db;

    const loaded = await loadExpertAndMaterials(db, expertId, {
      meetingIds: body.meetingIds,
      knowledgeSourceIds: body.knowledgeSourceIds,
      assetIds: body.assetIds,
      workspaceId: currentWorkspaceId(request),
    });
    if (!loaded.ok) { reply.status(loaded.status); return loaded.body; }
    const { userPrompt, sources, linkedPersonId } = loaded;

    reply.hijack();
    const raw = reply.raw;
    raw.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    raw.setHeader('Cache-Control', 'no-cache, no-transform');
    raw.setHeader('Connection', 'keep-alive');
    raw.setHeader('X-Accel-Buffering', 'no');
    raw.flushHeaders?.();

    let closed = false;
    request.raw.on('close', () => { closed = true; });
    const write = (event: string, data: unknown) => {
      if (closed || raw.writableEnded) return;
      raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    write('meta', { sources, promptChars: userPrompt.length });

    const heartbeat = setInterval(() => {
      if (!closed && !raw.writableEnded) raw.write(': ping\n\n');
    }, 10_000);

    try {
      const runRes = await runPersonProfileWithFallback({
        llmRouter: getLLMRouter(),
        fallbacks: readPersonLlmFallbackChannels(),
        userPrompt,
        systemPrompt: PERSON_LLM_PROFILE_SYSTEM_PROMPT,
        temperature: 0.5,
        maxTokens: 8192,
        isAborted: () => closed,
        onDelta: (delta) => write('delta', { delta }),
        onFallback: (info) => {
          request.log.warn({ expertId, ...info }, 'expert llm-profile stream switching to fallback channel');
          write('fallback', info);
        },
      });

      if (!closed) {
        const generatedAt = new Date().toISOString();
        if (body.persist && linkedPersonId && runRes.content) {
          try {
            await persistProfile(db, linkedPersonId, {
              content: runRes.content,
              model: runRes.model,
              generatedAt,
              sources,
            });
          } catch (e) {
            request.log.warn({ err: e, expertId, linkedPersonId }, 'expert llm-profile persist failed (non-fatal)');
          }
        }
        write('done', {
          content: runRes.content,
          model: runRes.model,
          usage: runRes.usage ?? null,
          generatedAt,
          sources,
          promptChars: userPrompt.length,
        });
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      request.log.error({ err: e, expertId }, 'expert llm-profile stream generation failed');
      write('error', { error: 'LLM_UNAVAILABLE', code: 'LLM_UNAVAILABLE', message: msg });
    } finally {
      clearInterval(heartbeat);
      if (!raw.writableEnded) raw.end();
    }
  });
}
