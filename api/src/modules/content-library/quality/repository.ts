import { createHash } from 'node:crypto';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { LLMAdapter } from '../types.js';
import { runContentModelJob } from '../model/jobs.js';
import { enrichmentFields, healDiscussion, type HealNode, type Review } from './healing.js';
import { scoreNodes, type Generate } from './scoring.js';

interface StoredNode extends HealNode { version: string; kind: string; signalTier: string | null }
const visible = `a.workspace_id=$1 AND a.confidentiality='public' AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE
  AND a.source_kind IN ('document','research-report','meeting','discussion')
  AND coalesce(a.metadata->'discussion'->>'isDM','false') <> 'true'`;

export function selfHealEnabled(policy?: { enabled?: unknown; dailyLimit?: unknown } | null) {
  const limit = policy?.dailyLimit;
  return policy?.enabled === true && typeof limit === 'number' && Number.isInteger(limit) && limit > 0 && limit <= 2147483647;
}

function hasValue(value: unknown) {
  return typeof value === 'string' ? !!value.trim() : !!value && typeof value === 'object' && Object.keys(value).length > 0;
}

/** Sources, confirmed assignments and business rubrics are always selected inside the same workspace. */
export async function readQualityNodes(db: StorylineQueryClient, workspaceId: string, ids: string[]): Promise<StoredNode[]> {
  const config = await db.query("SELECT external_id,data FROM content_dashboard_config WHERE workspace_id=$1 AND kind='domain'", [workspaceId]);
  const domains = new Map(config.rows.map(r => [r.external_id, r.data]));
  const rows = await db.query(`WITH RECURSIVE refs(origin,id,state,merged_into,name,kind) AS (
      SELECT id,id,state,merged_into,name,kind FROM kernel_registry_entries WHERE workspace_id=$1
        AND (kind='topic' OR (kind='entity' AND role='subject'))
      UNION SELECT r.origin,n.id,n.state,n.merged_into,n.name,n.kind FROM refs r JOIN kernel_registry_entries n
        ON n.workspace_id=$1 AND n.id=r.merged_into WHERE r.state='merged'
    ) SELECT a.id,a.title,a.signal_tier,left(coalesce(a.content,''),8000) AS body,
      md5(coalesce(a.content,'')) AS content_revision,a.metadata,a.source_kind,a.xmin::text AS version,
      (a.pinned IS TRUE OR a.is_pinned IS TRUE OR links.protected IS TRUE) AS protected,
      links.subjects,links.concepts,w.settings->'contentLibraryModelJobs'->'self_heal' AS policy
    FROM assets a JOIN workspaces w ON w.id=a.workspace_id
    LEFT JOIN LATERAL (SELECT array_remove(array_agg(DISTINCT entity.name ORDER BY entity.name),NULL) AS subjects,
        array_remove(array_agg(DISTINCT topic.name ORDER BY topic.name),NULL) AS concepts,
        bool_or(m.pinned OR s.topic_assignment='manual' OR s.label_source='manual') AS protected
      FROM content_storyline_members m JOIN content_storylines s ON s.id=m.storyline_id AND s.workspace_id=m.workspace_id
      LEFT JOIN refs topic ON topic.origin=s.topic_id AND topic.state='confirmed' AND topic.kind='topic'
      LEFT JOIN refs route ON route.id=topic.id AND route.state='confirmed'
      LEFT JOIN content_dashboard_config c ON c.entry_id=route.origin AND c.workspace_id=s.workspace_id AND c.kind='route'
      LEFT JOIN refs entity ON entity.origin=c.subject_id AND entity.state='confirmed' AND entity.kind='entity'
      WHERE m.workspace_id=a.workspace_id AND m.source_id=a.id AND s.merged_into IS NULL
        AND m.source_kind=CASE a.source_kind WHEN 'research-report' THEN 'document' ELSE a.source_kind END
    ) links ON true WHERE ${visible} AND a.id=ANY($2::text[]) ORDER BY a.id`, [workspaceId, ids]);
  return rows.rows.map(row => {
    const meta = row.metadata ?? {};
    const data = meta.discussion ?? {};
    const domain = data.domainId ?? meta.domainId ?? (domains.size === 1 ? config.rows[0].external_id : '');
    const domainConfig = domains.get(domain);
    const rubric = domainConfig?.businessValueRubric || '与本域核心业务目标、决策或交付的关联程度';
    const mode = domainConfig?.scoreMode === 'relative' ? 'relative' : 'absolute';
    const weight = typeof data.signalWeight === 'number' ? data.signalWeight : 0.5;
    const existing = { ...meta.archive?.enrichment, ...data.enrichment, ...meta.enrichment };
    const existingFields = enrichmentFields.filter(k => hasValue(existing[k]) || hasValue(data[k]));
    const subjects: string[] = row.subjects ?? [];
    const concepts: string[] = row.concepts ?? [];
    const score5 = typeof data.score5 === 'number' ? data.score5 : typeof data.signalScore === 'number' ? data.signalScore * 5 : undefined;
    const priorScore5 = score5 !== undefined && Number.isFinite(score5) && score5 >= 0 && score5 <= 5 ? score5 : undefined;
    const basis = createHash('sha256').update(JSON.stringify([row.id, row.title, row.content_revision, domain, rubric, mode,
      weight, subjects, concepts, priorScore5, enrichmentFields.map(k => existing[k] ?? data[k])])).digest('hex');
    return {
      id: row.id, title: row.title ?? '', summary: row.body.slice(0, 400), body: row.body, domain, mode, rubric, weight,
      enabled: selfHealEnabled(row.policy),
      protected: row.protected, subjects, concepts, existingFields, priorScore5, basis, version: row.version, kind: row.source_kind, signalTier: row.signal_tier,
      review: Array.isArray(meta.qualityReview?.audit) && typeof meta.qualityReview?.basis === 'string' ? meta.qualityReview as Review : null
    };
  });
}

const generator = (provider: LLMAdapter): Generate => (input, validate) => runContentModelJob(input, { provider, validate });

export async function assessAssets(workspaceId: string, ids: string[], provider: LLMAdapter) {
  const nodes = await withWorkspaceTx(workspaceId, db => readQualityNodes(db, workspaceId, ids));
  if (nodes.length !== new Set(ids).size) return undefined;
  return scoreNodes(workspaceId, nodes, generator(provider));
}

export async function readDiscussionReview(db: StorylineQueryClient, workspaceId: string, id: string) {
  const [node] = await readQualityNodes(db, workspaceId, [id]);
  if (!node || node.kind !== 'discussion') return undefined;
  return { id, signalTier: node.signalTier, review: node.review?.basis === node.basis ? node.review : null };
}

export async function healAsset(workspaceId: string, id: string, provider: LLMAdapter) {
  const [node] = await withWorkspaceTx(workspaceId, db => readQualityNodes(db, workspaceId, [id]));
  if (!node || node.kind !== 'discussion') return undefined;
  const result = await healDiscussion(workspaceId, node, generator(provider));
  if (!result.write || !result.review) return result;
  const next = result.review;
  const signalTier = next.action === 'resplit-queued' ? null : next.score.tier === 'mid' ? 'medium' : next.score.tier;
  const saved = await withWorkspaceTx(workspaceId, async db => {
    // Do not hold the asset connection across model calls. Discard stale output after a human edit or policy change.
    const [now] = await readQualityNodes(db, workspaceId, [id]);
    if (!now || now.protected || !now.enabled || now.basis !== node.basis || now.version !== node.version) return false;
    const update = await db.query(`UPDATE assets a SET
      metadata=jsonb_set(coalesce(a.metadata,'{}'::jsonb),'{qualityReview}',$3::jsonb,true),
      signal_tier=coalesce($4::text,a.signal_tier)
      WHERE ${visible} AND a.source_kind='discussion' AND a.id=$2 AND a.xmin::text=$5
        AND a.pinned IS NOT TRUE AND a.is_pinned IS NOT TRUE`,
      [workspaceId, id, JSON.stringify(next), signalTier, node.version]);
    return update.rowCount === 1;
  });
  return saved ? result : { status: 'changed', write: false, llmCalls: result.llmCalls, review: null };
}

export async function pendingResplits(db: StorylineQueryClient, workspaceId: string) {
  const rows = await db.query(`SELECT a.id FROM assets a WHERE ${visible} AND a.source_kind='discussion'
    AND a.metadata->'qualityReview'->>'needsResplit'='true' ORDER BY a.id`, [workspaceId]);
  if (!rows.rows.length) return [];
  const nodes = await readQualityNodes(db, workspaceId, rows.rows.map(r => r.id));
  return nodes.filter(n => !n.protected && n.review?.basis === n.basis).map(n => ({ id: n.id, subjectHint: n.review?.subjectHint ?? null }));
}

export async function discussionPage(db: StorylineQueryClient, workspaceId: string, after: string) {
  return (await db.query(`SELECT a.id FROM assets a WHERE ${visible} AND a.source_kind='discussion'
    AND a.id>$2 ORDER BY a.id LIMIT 100`, [workspaceId, after])).rows.map(r => String(r.id));
}
