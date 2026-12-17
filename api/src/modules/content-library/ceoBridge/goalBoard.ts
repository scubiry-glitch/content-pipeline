// api/src/modules/content-library/ceoBridge/goalBoard.ts
// A5.2 App 2 公开只读桥：目标看板 + 全局聚合（未解高张力、待核查事实）
// CEO 仅通过 content-library/index.ts 调用本模块，严禁直查 content_* 表。
import { editorialReady } from '../storylines/editorial.js';
import { readBoard } from '../views/storylineBoard.js';
import type { ViewMeta } from '../../../kernel/contracts/index.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { loadKnowledgeProjection } from '../views/projection.js';

type Reference = { lineId: string; version: string; ledgerIds: string[] };
export interface GoalBoardItem {
  reference?: Reference;
  lineKey: string;
  label: string;
  domainName: string | null;
  subjectNames: string[];
  goal: string | null;
  goalConfirmed: boolean;
  status: string;
  flags: string[];
  signalScore5: number;
  signalTier: string;
  memberCount: number;
  contentQualified: boolean;
  riskAlerts: string[];
}

export interface UnresolvedTensionItem {
  id: string;
  lineKey: string | null;
  title: string;
  reason: string;
  severity: 'high' | 'medium';
  source: 'consensus_divergence' | 'storyline_diagnostic';
  at: string | null;
}

export interface PendingFactCheckItem {
  assetId: string;
  title: string;
  claim: string;
  status: string;
  lineKeys: string[];
  at: string | null;
}

export interface CeoGoalBoardAggregate {
  goalBoard: GoalBoardItem[];
  unresolvedTensions: UnresolvedTensionItem[];
  pendingFactChecks: PendingFactCheckItem[];
  summary: {
    totalLines: number;
    confirmedGoals: number;
    linesWithRisks: number;
    unresolvedTensionCount: number;
    pendingFactCheckCount: number;
  };
  meta: ViewMeta;
}

export interface GoalBoardProjectionInput {
  references?: Map<string, Reference>;
  domains: Array<{ id: string; name: string; subjectIds: string[] }>;
  subjects: Array<{ id: string; name: string }>;
  lines: Array<{
    key: string;
    label: string;
    subjectIds: string[];
    memberCount: number;
    status: string;
    flags: string[];
    signal: { count: number; high: number; score5: number; tier: string };
    content: { qualified: boolean; reasons: string[] };
  }>;
  goals: Map<string, { goal: string; confirmed: boolean; updatedAt: string | null }>;
  assetEnrichments: Array<{
    assetId: string;
    title: string;
    at: string | null;
    lineKeys: string[];
    factCheck?: Record<string, unknown> | null;
    consensusMap?: Record<string, unknown> | null;
  }>;
  meta: ViewMeta;
}

const VERIFIED_STATUSES = new Set(['verified', 'confirmed', 'true', 'passed', '已核实', '已验证']);

export function buildGoalBoardAndAggregate(input: GoalBoardProjectionInput): CeoGoalBoardAggregate {
  const subjectNameById = new Map(input.subjects.map((s) => [s.id, s.name]));
  const domainNameBySubject = new Map<string, string>();
  for (const d of input.domains) {
    for (const sid of d.subjectIds) {
      if (!domainNameBySubject.has(sid)) domainNameBySubject.set(sid, d.name);
    }
  }

  const goalBoard: GoalBoardItem[] = [];
  const unresolvedTensions: UnresolvedTensionItem[] = [];
  const pendingFactChecks: PendingFactCheckItem[] = [];

  for (const line of input.lines) {
    const goalRec = input.goals.get(line.key) ?? null;
    const subjectNames = line.subjectIds.map((id) => subjectNameById.get(id)).filter(Boolean) as string[];
    const domainName = line.subjectIds.map((id) => domainNameBySubject.get(id)).find(Boolean) ?? null;

    const riskAlerts: string[] = [];
    if (line.flags.includes('dirty')) riskAlerts.push('脏归属待清理');
    if (line.flags.includes('split_review')) riskAlerts.push('疑似分裂待合并');
    if (!line.content.qualified) {
      riskAlerts.push(...(line.content.reasons.length ? line.content.reasons : ['内容未达标']));
    }

    goalBoard.push({
      lineKey: line.key,
      reference: input.references?.get(line.key),
      label: line.label,
      domainName,
      subjectNames,
      goal: goalRec?.goal ?? null,
      goalConfirmed: Boolean(goalRec?.confirmed),
      status: line.status,
      flags: line.flags,
      signalScore5: line.signal.score5,
      signalTier: line.signal.tier,
      memberCount: line.memberCount,
      contentQualified: line.content.qualified,
      riskAlerts,
    });

    if (line.flags.includes('dirty') || line.flags.includes('split_review')) {
      unresolvedTensions.push({
        id: `diag:${line.key}`,
        lineKey: line.key,
        title: line.label,
        reason: riskAlerts.join('；'),
        severity: line.flags.includes('dirty') ? 'high' : 'medium',
        source: 'storyline_diagnostic',
        at: null,
      });
    }
  }

  for (const asset of input.assetEnrichments) {
    // 提取未解决分歧（高张力）
    const cm = asset.consensusMap as { divergences?: unknown[]; conflicts?: unknown[] } | null | undefined;
    const divs = [...(Array.isArray(cm?.divergences) ? cm.divergences : []), ...(Array.isArray(cm?.conflicts) ? cm.conflicts : [])];
    divs.forEach((raw, idx) => {
      const item = raw as { topic?: string; summary?: string; description?: string; title?: string };
      const title = String(item?.topic || item?.title || asset.title).trim();
      const reason = String(item?.summary || item?.description || '存在未解决共识分歧').trim();
      if (!title) return;
      unresolvedTensions.push({
        id: `div:${asset.assetId}:${idx}`,
        lineKey: asset.lineKeys[0] ?? null,
        title,
        reason,
        severity: 'high',
        source: 'consensus_divergence',
        at: asset.at,
      });
    });

    // 提取待核查事实
    const fc = asset.factCheck as { claims?: unknown[]; items?: unknown[]; status?: string; summary?: string } | null | undefined;
    const claims = [...(Array.isArray(fc?.claims) ? fc.claims : []), ...(Array.isArray(fc?.items) ? fc.items : [])];
    for (const raw of claims) {
      const c = raw as { claim?: string; text?: string; statement?: string; status?: string; verdict?: string };
      const status = String(c?.status || c?.verdict || fc?.status || 'pending').trim().toLowerCase();
      if (VERIFIED_STATUSES.has(status)) continue;
      const claim = String(c?.claim || c?.text || c?.statement || '').trim();
      if (!claim) continue;
      pendingFactChecks.push({
        assetId: asset.assetId,
        title: asset.title,
        claim,
        status,
        lineKeys: asset.lineKeys,
        at: asset.at,
      });
    }
  }

  goalBoard.sort(
    (a, b) =>
      Number(b.goalConfirmed) - Number(a.goalConfirmed) ||
      b.riskAlerts.length - a.riskAlerts.length ||
      b.signalScore5 - a.signalScore5 ||
      a.label.localeCompare(b.label, 'zh'),
  );

  return {
    goalBoard,
    unresolvedTensions: unresolvedTensions.slice(0, 40),
    pendingFactChecks: pendingFactChecks.slice(0, 40),
    summary: {
      totalLines: goalBoard.length,
      confirmedGoals: goalBoard.filter((g) => g.goalConfirmed).length,
      linesWithRisks: goalBoard.filter((g) => g.riskAlerts.length > 0).length,
      unresolvedTensionCount: unresolvedTensions.length,
      pendingFactCheckCount: pendingFactChecks.length,
    },
    meta: input.meta,
  };
}

/** App 2 公开只读接口：供 CEO 规划台与每日焦点读取目标看板与全局聚合 */
export async function readCeoGoalBoardAndAggregate(
  db: StorylineQueryClient,
  workspaceId: string,
  opts: { scopeId?: string | null } = {},
): Promise<CeoGoalBoardAggregate> {
  const projection = await loadKnowledgeProjection(db, workspaceId, opts.scopeId ?? null);

  // 读取人工确认目标（若迁移 025 尚未执行则优雅降级为空 Map）
  const goals = new Map<string, { goal: string; confirmed: boolean; updatedAt: string | null }>();
  try {
    const gRes = await db.query(
      `SELECT line_key, goal, confirmed, updated_at FROM content_storyline_goals WHERE workspace_id = $1`,
      [workspaceId],
    );
    for (const r of gRes.rows) {
      goals.set(String(r.line_key), {
        goal: String(r.goal),
        confirmed: Boolean(r.confirmed),
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
      });
    }
  } catch {
    /* 027-storyline-goals.sql 未执行时安全降级 */
  }

  // 知识库在范围内人工确认的目标优先于旧的全局草稿或历史值。
  if (await editorialReady(db)) {
    const confirmed = await db.query(
      `SELECT line_key, goal, confirmed_at FROM content_storyline_confirmed_goals
       WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid`,
      [workspaceId, opts.scopeId ?? null],
    );
    for (const row of confirmed.rows) goals.set(row.line_key, {
      goal: row.goal, confirmed: true, updatedAt: new Date(row.confirmed_at).toISOString(),
    });
  }

  // 读取当前工作区文档的预计算富化结果（factCheck / consensusMap）
  const docNodes = projection.nodes.filter((n) => n.kind === 'document');
  const assetIds = docNodes.map((n) => n.id);
  const lineKeysByAsset = new Map(docNodes.map((n) => [n.id, n.lineKeys]));
  const assetEnrichments: GoalBoardProjectionInput['assetEnrichments'] = [];

  if (assetIds.length > 0) {
    try {
      const aRes = await db.query(
        `SELECT id, title, created_at,
                COALESCE(metadata->'archive'->'enrichment', metadata->'enrichment') AS enrichment
         FROM assets
         WHERE workspace_id = $1
           AND id = ANY($2::text[])
           AND (metadata->'archive'->'enrichment' IS NOT NULL OR metadata->'enrichment' IS NOT NULL)
         LIMIT 200`,
        [workspaceId, assetIds],
      );
      for (const row of aRes.rows) {
        const enr = (row.enrichment && typeof row.enrichment === 'object' ? row.enrichment : {}) as Record<string, any>;
        assetEnrichments.push({
          assetId: String(row.id),
          title: String(row.title ?? row.id),
          at: row.created_at ? new Date(row.created_at).toISOString() : null,
          lineKeys: lineKeysByAsset.get(String(row.id)) ?? [],
          factCheck: enr.factCheck ?? null,
          consensusMap: enr.consensusMap ?? null,
        });
      }
    } catch {
      /* metadata 缺省时安全降级 */
    }
  }

  const references = new Map<string, Reference>();
  if (projection.growth && projection.lines.length) {
    const board = await readBoard(db, workspaceId, projection, {
      scopeId: opts.scopeId ?? undefined, limit: projection.lines.length, offset: 0,
    });
    for (const line of board.data.items) {
      const ledgerIds = line.issues.flatMap(issue => issue.facts.flatMap(f => f.sources))
        .filter(f => ['decision', 'commitment', 'question', 'risk'].includes(f.kind))
        .map(f => f.kind + ':' + f.id).sort();
      references.set(line.key, { lineId: line.lineId, version: line.version, ledgerIds: [...new Set(ledgerIds)] });
    }
  }
  return buildGoalBoardAndAggregate({
    references,
    domains: projection.domains,
    subjects: projection.subjects,
    lines: projection.lines,
    goals,
    assetEnrichments,
    meta: projection.meta(projection.nodes),
  });
}
