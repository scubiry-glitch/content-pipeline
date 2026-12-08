// ceoBridge/situationFeed.ts — App 2 给 CEO 态势房间（P4 / P5-2）的公开只读数据桥
//
// ADR-006 规则 5：CEO 不直接查 content_* 表，统一经 content-library/index.ts 调用本模块。
// 提供三项能力：
//   1. listDerivedExternalStakeholders：从 L0 外部实体（mn_relations→content_entities）× 知识库研报推导利益相关方
//   2. listKnowledgeBaseSignals：知识库非会议资料与高置信外部事实（去重），供信号墙消费
//   3. collectKbExternalTopics：知识库非会议资料议题汇总 + 证据文档，供态势「盲区雷达」与 L5 会议议题求差集

import type { DatabaseAdapter } from '../types.js';

export type StakeholderKind = 'customer' | 'regulator' | 'investor' | 'press' | 'partner';

export interface DerivedStakeholder {
  id: string;
  entityId: string;
  name: string;
  kind: StakeholderKind;
  heat: number;
  last_signal_at: string | null;
  description: string;
  escalation_path: string | null;
  signals_30d_count: number;
  meetings_90d: number;
  meetings_total: number;
  kb_docs_count: number;
  risks_count: number;
  decisions_count: number;
  last_signal_summary: string;
  source: 'l0_kb';
  latest_meeting_id: string | null;
  latest_meeting_title: string | null;
  latest_asset_id: string | null;
  latest_asset_title: string | null;
}

export interface KbExternalSignal {
  id: string;
  stakeholder_id: null;
  stakeholder_name: string;
  kind: string;
  signal_text: string;
  sentiment: number | null;
  captured_at: string;
  ref_asset_id: string | null;
  asset_title: string | null;
  source_url: string | null;
  source_type: 'kb';
}

export interface KbAssetRef {
  assetId: string;
  title: string;
  date: string;
  sampleFact?: string;
}

export interface KbExternalTopic {
  topic: string;
  kind: 'kb_topic' | 'kb_entity';
  docCount: number;
  factCount: number;
  latestDate: string;
  evidence: KbAssetRef[];
}

export interface KbExternalCorpus {
  uniqueExternalDocs: number;
  totalExternalFacts: number;
  latestExternalDate: string | null;
  topics: KbExternalTopic[];
}

const NOISE_ENTITY_NAMES = new Set([
  'customers', 'customer', 'users', 'user', 'clients', 'client', 'team', 'company', 'market',
  '公司', '企业', '机构', '团队', '部门', '我们', '内部', '市场', '行业', '项目', '平台', '系统',
  '报告', '业务', '产品', '客户群', '全国', '我国', '中国', '美国', '北京', '上海', '深圳', '广州',
  '全国重点18城', '行业报告', '研究报告', '未分类', '白皮书',
]);

const STOP_KB_TOPICS = new Set([
  '未分类', '行业报告', '行业研究', '研究报告', '白皮书', '财务报告', '专家访谈', '专题报告',
  '深度报告', '深度研究', '报告', '中国', '我国', '美国', '全球', '北京', '上海', '深圳', '广州',
  '全国重点18城', '商业模式', '数字化', '2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026',
  // 研报出品机构名（属于来源而非议题）
  '中信证券', '中金公司', '华泰证券', '国联证券', '国金证券', '中泰证券', '五矿证券', '广发证券',
  '招商证券', '海通证券', '国泰君安', '兴业证券', '天风证券', '艾瑞咨询', '易观', '贝壳研究院', '链家研究院', '36kr',
]);

const RESEARCH_FIRM_RE = /(?:证券|研究院|咨询|研究所|白皮书|报告)$/;

/** 过滤明显非外部实体的通用占位词 */
export function isNoiseEntityName(name: string): boolean {
  const n = String(name ?? '').trim();
  if (n.length < 2) return true;
  if (/^\d{4}年?$/.test(n)) return true;
  if (NOISE_ENTITY_NAMES.has(n) || NOISE_ENTITY_NAMES.has(n.toLowerCase())) return true;
  return false;
}

/** 过滤研报出品机构 / 年份 / 通用词，保留实质议题 */
export function isStopKbTopic(topic: string): boolean {
  const t = String(topic ?? '').trim();
  if (t.length < 2 || t.length > 32) return true;
  if (/^\d{4}年?$/.test(t)) return true;
  if (STOP_KB_TOPICS.has(t) || STOP_KB_TOPICS.has(t.toLowerCase())) return true;
  if (RESEARCH_FIRM_RE.test(t)) return true;
  return false;
}

/** 按名称与实体类型确定性归类利益相关方类型 */
export function classifyExternalStakeholderKind(name: string, _entityType?: string): StakeholderKind {
  const n = String(name ?? '');
  if (/监管|证监会|银保监|金管|住建|数据局|发改委|部委|政府|央行|人民银行|国资|城投|协会|交易所|财政|税务|网信/.test(n)) {
    return 'regulator';
  }
  if (/银行|信托|证券|基金|投资|资本|保险|银联|理财|金融|LP|股东|董事/.test(n)) {
    return 'investor';
  }
  if (/媒体|财经|报道|日报|周刊|36氪|36kr|虎嗅|晚点/.test(n)) {
    return 'press';
  }
  if (/客户|租客|业主|房东|租户|消费者|用户/.test(n)) {
    return 'customer';
  }
  return 'partner';
}

/** 根据近 30/90 天会议活跃度、风险数、知识库研报数与新鲜度计算 0.15..0.98 热度 */
export function computeExternalStakeholderHeat(input: {
  meetings30d: number;
  meetings90d: number;
  meetingsTotal: number;
  risksCount: number;
  kbDocsCount: number;
  lastSignalAt: string | null;
  now?: Date;
}): number {
  const now = input.now ?? new Date();
  const m30 = Math.min(input.meetings30d, 4) / 4;
  const m90 = Math.min(input.meetings90d, 8) / 8;
  const risk = Math.min(input.risksCount, 6) / 6;
  const kb = Math.min(input.kbDocsCount, 8) / 8;
  const raw = 0.22 + m30 * 0.28 + m90 * 0.28 + risk * 0.16 + kb * 0.14;
  let decay = 1;
  if (input.lastSignalAt) {
    const days = Math.max(0, (now.getTime() - new Date(input.lastSignalAt).getTime()) / 86_400_000);
    if (days > 120) decay = 0.72;
    else if (days > 60) decay = 0.85;
  } else {
    decay = 0.75;
  }
  return Number(Math.max(0.15, Math.min(0.98, raw * decay)).toFixed(3));
}

const day = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : '');

/**
 * P4：从 L0 外部实体（会议关系指向的 company/organization）+ App 2 知识库非会议研报推导利益相关方。
 * 同一实体合并两边信号，按近期活跃度与热度排序。
 */
export async function listDerivedExternalStakeholders(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: { scopeId?: string; kind?: string; limit?: number; now?: Date } = {},
): Promise<DerivedStakeholder[]> {
  const limit = Math.min(Math.max(opts.limit ?? 16, 1), 40);
  const now = opts.now ?? new Date();

  // 1. L0 会议提到的外部组织/公司（经 mn_relations → content_entities，取 v_mn_meeting 真实业务日期）
  const l0Res = await db.query(
    `SELECT e.id::text AS entity_id, e.canonical_name AS name, e.entity_type,
            COUNT(DISTINCT m.id)::int AS meetings_total,
            COUNT(DISTINCT m.id) FILTER (WHERE m.meeting_date > $3::timestamptz - INTERVAL '30 days')::int AS meetings_30d,
            COUNT(DISTINCT m.id) FILTER (WHERE m.meeting_date > $3::timestamptz - INTERVAL '90 days')::int AS meetings_90d,
            MAX(m.meeting_date) AS last_meeting_at,
            COUNT(*) FILTER (WHERE r.src_type = 'mn.risk')::int AS risks_count,
            COUNT(*) FILTER (WHERE r.src_type = 'mn.decision')::int AS decisions_count,
            (ARRAY_AGG(m.id::text ORDER BY m.meeting_date DESC))[1] AS latest_meeting_id,
            (ARRAY_AGG(m.title ORDER BY m.meeting_date DESC))[1] AS latest_meeting_title,
            (SELECT rr.text FROM mn_relations r2
               JOIN mn_risks rr ON rr.id = r2.src_id AND rr.node_status = 'active'
              WHERE r2.dst_id = e.id AND r2.src_type = 'mn.risk' AND r2.status IN ('active', 'proposed')
                AND ($1::uuid IS NULL OR r2.workspace_id = $1::uuid)
              ORDER BY r2.created_at DESC LIMIT 1) AS latest_risk,
            (SELECT dd.title FROM mn_relations r2
               JOIN mn_decisions dd ON dd.id = r2.src_id AND dd.node_status = 'active'
              WHERE r2.dst_id = e.id AND r2.src_type = 'mn.decision' AND r2.status IN ('active', 'proposed')
                AND ($1::uuid IS NULL OR r2.workspace_id = $1::uuid)
              ORDER BY r2.created_at DESC LIMIT 1) AS latest_decision
       FROM mn_relations r
       JOIN content_entities e ON e.id = r.dst_id
       JOIN v_mn_meeting m ON m.id::text = r.meeting_id::text
      WHERE r.dst_type IN ('content.entity', 'ce.entity')
        AND r.status IN ('active', 'proposed')
        AND e.entity_type IN ('company', 'organization')
        AND ($1::uuid IS NULL OR r.workspace_id = $1::uuid)
        AND ($2::uuid IS NULL OR EXISTS (
          SELECT 1 FROM mn_scope_members sm
           WHERE sm.meeting_id::text = m.id::text AND sm.scope_id = $2::uuid
        ))
      GROUP BY e.id, e.canonical_name, e.entity_type
      ORDER BY meetings_90d DESC, meetings_total DESC, last_meeting_at DESC NULLS LAST
      LIMIT 40`,
    [workspaceId, opts.scopeId ?? null, now.toISOString()],
  );

  // 2. App 2 知识库非会议资料中高频外部实体（按去重后的研报标题计数）
  const kbRes = await db.query(
    `WITH ext_assets AS (
       SELECT DISTINCT ON (trim(a.title)) a.id, trim(a.title) AS title,
              COALESCE(a.published_at, a.created_at) AS doc_at
         FROM assets a
        WHERE ($1::uuid IS NULL OR a.workspace_id = $1::uuid)
          AND a.is_deleted IS NOT TRUE
          AND NOT EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id)
        ORDER BY trim(a.title), a.created_at DESC
     )
     SELECT trim(f.subject) AS name,
            COUNT(DISTINCT ea.id)::int AS kb_docs,
            MAX(ea.doc_at) AS last_kb_at,
            (ARRAY_AGG(ea.id ORDER BY ea.doc_at DESC))[1] AS latest_asset_id,
            (ARRAY_AGG(ea.title ORDER BY ea.doc_at DESC))[1] AS latest_asset_title,
            (ARRAY_AGG(concat_ws(' ', f.subject, f.predicate, f.object) ORDER BY f.confidence DESC NULLS LAST))[1] AS top_fact
       FROM content_facts f
       JOIN ext_assets ea ON ea.id = f.asset_id
      WHERE f.is_current IS NOT FALSE
        AND length(trim(COALESCE(f.subject, ''))) BETWEEN 2 AND 24
      GROUP BY trim(f.subject)
     HAVING COUNT(DISTINCT ea.id) >= 3
      ORDER BY kb_docs DESC, last_kb_at DESC NULLS LAST
      LIMIT 30`,
    [workspaceId],
  );

  const kbByName = new Map<string, any>();
  for (const row of kbRes.rows) {
    const n = String(row.name ?? '').trim();
    if (!n || isNoiseEntityName(n) || RESEARCH_FIRM_RE.test(n)) continue;
    kbByName.set(n.toLowerCase(), row);
  }

  const seen = new Set<string>();
  const out: DerivedStakeholder[] = [];

  for (const row of l0Res.rows) {
    const name = String(row.name ?? '').trim();
    if (!name || isNoiseEntityName(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const kb = kbByName.get(key);
    const kind = classifyExternalStakeholderKind(name, row.entity_type);
    if (opts.kind && kind !== opts.kind) continue;

    const meetings30d = Number(row.meetings_30d ?? 0);
    const meetings90d = Number(row.meetings_90d ?? 0);
    const meetingsTotal = Number(row.meetings_total ?? 0);
    const risksCount = Number(row.risks_count ?? 0);
    const decisionsCount = Number(row.decisions_count ?? 0);
    const kbDocsCount = Number(kb?.kb_docs ?? 0);

    const tsCandidates = [row.last_meeting_at, kb?.last_kb_at]
      .filter(Boolean)
      .map((t) => new Date(t as string).toISOString())
      .sort();
    const lastSignalAt = tsCandidates.length > 0 ? tsCandidates[tsCandidates.length - 1] : null;

    const descParts: string[] = [];
    if (meetings90d > 0) descParts.push(`近 90 天 ${meetings90d} 场会`);
    else if (meetingsTotal > 0) descParts.push(`累计 ${meetingsTotal} 场会`);
    if (risksCount > 0) descParts.push(`${risksCount} 项风险`);
    if (kbDocsCount > 0) descParts.push(`知识库 ${kbDocsCount} 份资料`);

    const summary = row.latest_risk
      ? `风险：${String(row.latest_risk).slice(0, 140)}`
      : row.latest_decision
        ? `决策：${String(row.latest_decision).slice(0, 140)}`
        : kb?.top_fact
          ? `知识库：${String(kb.top_fact).slice(0, 140)}`
          : row.latest_meeting_title
            ? `最近会议：${String(row.latest_meeting_title)}`
            : '来自 L0 实体与知识库追踪';

    out.push({
      id: `l0-${row.entity_id}`,
      entityId: String(row.entity_id),
      name,
      kind,
      heat: computeExternalStakeholderHeat({
        meetings30d, meetings90d, meetingsTotal, risksCount, kbDocsCount, lastSignalAt, now,
      }),
      last_signal_at: lastSignalAt,
      description: descParts.join(' · ') || 'L0 外部实体',
      escalation_path: null,
      signals_30d_count: meetings30d + (kbDocsCount > 0 ? 1 : 0),
      meetings_90d: meetings90d,
      meetings_total: meetingsTotal,
      kb_docs_count: kbDocsCount,
      risks_count: risksCount,
      decisions_count: decisionsCount,
      last_signal_summary: summary,
      source: 'l0_kb',
      latest_meeting_id: row.latest_meeting_id ?? null,
      latest_meeting_title: row.latest_meeting_title ?? null,
      latest_asset_id: kb?.latest_asset_id ?? null,
      latest_asset_title: kb?.latest_asset_title ?? null,
    });
  }

  // 补充仅出现在知识库里的高频外部同行/监管机构（如 证监会 / 自如 / 万科泊寓 / 蚂蚁金服），最多补 6 个，避免淹没近期会议实体
  let kbExtras = 0;
  for (const [key, kb] of kbByName.entries()) {
    if (kbExtras >= 6) break;
    if (seen.has(key)) continue;
    const name = String(kb.name).trim();
    // 只补充像机构/同行/监管的实体（跳过抽象概念如 集中式公寓 / 长租公寓行业）
    if (/行业$|公寓$|市场$|基金$|投顾$|企业$/.test(name)) continue;
    const kind = classifyExternalStakeholderKind(name);
    if (opts.kind && kind !== opts.kind) continue;
    seen.add(key);
    kbExtras += 1;

    const kbDocsCount = Number(kb.kb_docs ?? 0);
    const lastSignalAt = kb.last_kb_at ? new Date(kb.last_kb_at).toISOString() : null;
    out.push({
      id: `kb-${key}`,
      entityId: `kb-${key}`,
      name,
      kind,
      heat: computeExternalStakeholderHeat({
        meetings30d: 0, meetings90d: 0, meetingsTotal: 0, risksCount: 0, kbDocsCount, lastSignalAt, now,
      }),
      last_signal_at: lastSignalAt,
      description: `知识库 ${kbDocsCount} 份外部资料 · 近 90 天 0 场会`,
      escalation_path: null,
      signals_30d_count: 0,
      meetings_90d: 0,
      meetings_total: 0,
      kb_docs_count: kbDocsCount,
      risks_count: 0,
      decisions_count: 0,
      last_signal_summary: kb.top_fact ? `知识库：${String(kb.top_fact).slice(0, 140)}` : `来源：${kb.latest_asset_title ?? '知识库'}`,
      source: 'l0_kb',
      latest_meeting_id: null,
      latest_meeting_title: null,
      latest_asset_id: kb.latest_asset_id ?? null,
      latest_asset_title: kb.latest_asset_title ?? null,
    });
  }

  out.sort((a, b) => b.heat - a.heat || b.meetings_90d - a.meetings_90d || b.kb_docs_count - a.kb_docs_count);
  return out.slice(0, limit);
}

/**
 * P4：知识库外部信号（去重后的非会议研报 + 高置信事实），供态势信号墙与 ceo_external_signals 合并展示。
 */
export async function listKnowledgeBaseSignals(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: { limit?: number } = {},
): Promise<KbExternalSignal[]> {
  const limit = Math.min(Math.max(opts.limit ?? 12, 1), 30);
  const res = await db.query(
    `WITH ext_assets AS (
       SELECT DISTINCT ON (trim(a.title)) a.id, trim(a.title) AS title, a.domain,
              a.source_id, a.file_url,
              COALESCE(a.published_at, a.created_at) AS doc_at
         FROM assets a
        WHERE ($1::uuid IS NULL OR a.workspace_id = $1::uuid)
          AND a.is_deleted IS NOT TRUE
          AND NOT EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id)
        ORDER BY trim(a.title), a.created_at DESC
     )
     SELECT ea.id AS asset_id, ea.title AS asset_title, ea.domain, ea.doc_at,
            f.id::text AS fact_id,
            f.subject,
            concat_ws(' ', f.subject, f.predicate, f.object) AS statement,
            f.confidence
       FROM ext_assets ea
       LEFT JOIN LATERAL (
         SELECT id, subject, predicate, object, confidence
           FROM content_facts
          WHERE asset_id = ea.id AND is_current IS NOT FALSE
            AND length(concat_ws(' ', subject, predicate, object)) >= 12
          ORDER BY confidence DESC NULLS LAST, created_at DESC
          LIMIT 1
       ) f ON true
      ORDER BY (f.id IS NOT NULL) DESC, ea.doc_at DESC NULLS LAST, f.confidence DESC NULLS LAST
      LIMIT $2`,
    [workspaceId, limit],
  );

  return res.rows.map((r: any) => {
    const rawSubj = String(r.subject ?? '').trim();
    const label = (!isNoiseEntityName(rawSubj) ? rawSubj : String(r.domain || '知识库研报')).trim();
    const text = r.statement
      ? `${String(r.statement).slice(0, 180)}（来源：${String(r.asset_title).slice(0, 48)}）`
      : `新增外部资料：《${String(r.asset_title).slice(0, 120)}》`;
    return {
      id: `kb-sig-${r.fact_id ?? r.asset_id}`,
      stakeholder_id: null,
      stakeholder_name: label,
      kind: 'kb',
      signal_text: text,
      sentiment: null,
      captured_at: r.doc_at ? new Date(r.doc_at).toISOString() : new Date().toISOString(),
      ref_asset_id: String(r.asset_id),
      asset_title: String(r.asset_title),
      source_url: null,
      source_type: 'kb' as const,
    };
  });
}

/**
 * P5-2：汇总 App 2 知识库非会议资料的外部议题 + 证据文档，供「盲区雷达」与会议 L5 议题求差集。
 */
export async function collectKbExternalTopics(
  db: DatabaseAdapter,
  workspaceId: string | null,
  opts: { limit?: number } = {},
): Promise<KbExternalCorpus> {
  const limit = Math.min(Math.max(opts.limit ?? 40, 5), 60);

  const summaryRes = await db.query(
    `WITH ext_assets AS (
       SELECT DISTINCT ON (trim(a.title)) a.id, trim(a.title) AS title,
              COALESCE(a.published_at, a.created_at) AS doc_at
         FROM assets a
        WHERE ($1::uuid IS NULL OR a.workspace_id = $1::uuid)
          AND a.is_deleted IS NOT TRUE
          AND NOT EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id)
        ORDER BY trim(a.title), a.created_at DESC
     )
     SELECT COUNT(*)::int AS unique_docs,
            MAX(doc_at) AS latest_dt,
            (SELECT COUNT(*)::int FROM content_facts f
              WHERE f.is_current IS NOT FALSE
                AND f.asset_id IN (SELECT id FROM ext_assets)) AS total_facts
       FROM ext_assets`,
    [workspaceId],
  );
  const sRow = summaryRes.rows[0] ?? {};

  // 1. 按标签聚类的知识库外部议题（去重后 ≥ 2 份文档）
  const tagRes = await db.query(
    `WITH ext_assets AS (
       SELECT DISTINCT ON (trim(a.title)) a.id, trim(a.title) AS title,
              COALESCE(a.published_at, a.created_at) AS doc_at,
              COALESCE(a.tags, '[]'::jsonb) || COALESCE(a.auto_tags, '[]'::jsonb) || COALESCE(a.ai_tags, '[]'::jsonb) AS all_tags
         FROM assets a
        WHERE ($1::uuid IS NULL OR a.workspace_id = $1::uuid)
          AND a.is_deleted IS NOT TRUE
          AND NOT EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id)
        ORDER BY trim(a.title), a.created_at DESC
     ),
     tag_docs AS (
       SELECT DISTINCT trim(t) AS topic, ea.id AS asset_id, ea.title, ea.doc_at
         FROM ext_assets ea,
              LATERAL jsonb_array_elements_text(ea.all_tags) AS t
        WHERE length(trim(t)) BETWEEN 2 AND 32
     )
     SELECT td.topic,
            COUNT(DISTINCT td.asset_id)::int AS doc_count,
            MAX(td.doc_at) AS latest_dt,
            (SELECT jsonb_agg(ev) FROM (
              SELECT td2.asset_id AS "assetId", td2.title, td2.doc_at AS date
                FROM tag_docs td2
               WHERE td2.topic = td.topic
               ORDER BY td2.doc_at DESC NULLS LAST, td2.asset_id
               LIMIT 5
            ) ev) AS evidence
       FROM tag_docs td
      GROUP BY td.topic
     HAVING COUNT(DISTINCT td.asset_id) >= 2
      ORDER BY doc_count DESC, latest_dt DESC NULLS LAST
      LIMIT 80`,
    [workspaceId],
  );

  // 2. 按 content_facts.subject 聚类的知识库外部实体/议题（去重后 ≥ 3 份文档，附带代表事实）
  const subjRes = await db.query(
    `WITH ext_assets AS (
       SELECT DISTINCT ON (trim(a.title)) a.id, trim(a.title) AS title,
              COALESCE(a.published_at, a.created_at) AS doc_at
         FROM assets a
        WHERE ($1::uuid IS NULL OR a.workspace_id = $1::uuid)
          AND a.is_deleted IS NOT TRUE
          AND NOT EXISTS (SELECT 1 FROM v_mn_meeting v WHERE v.id::text = a.id)
        ORDER BY trim(a.title), a.created_at DESC
     ),
     subj_docs AS (
       SELECT trim(f.subject) AS topic, ea.id AS asset_id, ea.title, ea.doc_at,
              COUNT(f.id)::int AS facts_in_doc,
              (ARRAY_AGG(concat_ws(' ', f.subject, f.predicate, f.object) ORDER BY f.confidence DESC NULLS LAST))[1] AS sample_fact
         FROM content_facts f
         JOIN ext_assets ea ON ea.id = f.asset_id
        WHERE f.is_current IS NOT FALSE
          AND length(trim(COALESCE(f.subject, ''))) BETWEEN 2 AND 24
        GROUP BY trim(f.subject), ea.id, ea.title, ea.doc_at
     )
     SELECT sd.topic,
            COUNT(DISTINCT sd.asset_id)::int AS doc_count,
            SUM(sd.facts_in_doc)::int AS fact_count,
            MAX(sd.doc_at) AS latest_dt,
            (SELECT jsonb_agg(ev) FROM (
              SELECT sd2.asset_id AS "assetId", sd2.title, sd2.doc_at AS date, sd2.sample_fact AS "sampleFact"
                FROM subj_docs sd2
               WHERE sd2.topic = sd.topic
               ORDER BY sd2.facts_in_doc DESC, sd2.doc_at DESC NULLS LAST
               LIMIT 5
            ) ev) AS evidence
       FROM subj_docs sd
      GROUP BY sd.topic
     HAVING COUNT(DISTINCT sd.asset_id) >= 3
      ORDER BY doc_count DESC, fact_count DESC
      LIMIT 60`,
    [workspaceId],
  );

  const merged = new Map<string, KbExternalTopic>();
  const addTopic = (
    rawTopic: string,
    kind: 'kb_topic' | 'kb_entity',
    docCount: number,
    factCount: number,
    latestDt: unknown,
    rawEvidence: any[],
  ) => {
    const topic = String(rawTopic ?? '').trim();
    if (!topic || isStopKbTopic(topic)) return;
    const key = topic.toLowerCase();
    const evidence: KbAssetRef[] = (Array.isArray(rawEvidence) ? rawEvidence : [])
      .filter((e) => e?.assetId && e?.title)
      .map((e) => ({
        assetId: String(e.assetId),
        title: String(e.title),
        date: day(e.date),
        ...(e.sampleFact ? { sampleFact: String(e.sampleFact).slice(0, 140) } : {}),
      }));
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        topic,
        kind,
        docCount,
        factCount,
        latestDate: day(latestDt),
        evidence,
      });
    } else {
      existing.docCount = Math.max(existing.docCount, docCount);
      existing.factCount = Math.max(existing.factCount, factCount);
      const d = day(latestDt);
      if (d > existing.latestDate) existing.latestDate = d;
      const seenIds = new Set(existing.evidence.map((e) => e.assetId));
      for (const e of evidence) {
        if (!seenIds.has(e.assetId) && existing.evidence.length < 5) {
          existing.evidence.push(e);
          seenIds.add(e.assetId);
        } else if (e.sampleFact) {
          const hit = existing.evidence.find((x) => x.assetId === e.assetId);
          if (hit && !hit.sampleFact) hit.sampleFact = e.sampleFact;
        }
      }
    }
  };

  for (const r of tagRes.rows) {
    addTopic(r.topic, 'kb_topic', Number(r.doc_count ?? 0), 0, r.latest_dt, r.evidence);
  }
  for (const r of subjRes.rows) {
    addTopic(r.topic, 'kb_entity', Number(r.doc_count ?? 0), Number(r.fact_count ?? 0), r.latest_dt, r.evidence);
  }

  const topics = [...merged.values()]
    .sort((a, b) => b.docCount - a.docCount || b.factCount - a.factCount || (b.latestDate > a.latestDate ? 1 : -1))
    .slice(0, limit);

  return {
    uniqueExternalDocs: Number(sRow.unique_docs ?? 0),
    totalExternalFacts: Number(sRow.total_facts ?? 0),
    latestExternalDate: sRow.latest_dt ? day(sRow.latest_dt) : null,
    topics,
  };
}
