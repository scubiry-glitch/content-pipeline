import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authenticate } from '../../../middleware/auth.js';
import { sourceKey } from '../storylines/aggregation.js';
import { inferLineCausality } from '../storylines/causality.js';
import { registrySubjectDomainReady } from '../../../kernel/registry/index.js';
import { graphAssignmentsReady } from '../storylines/subjectAssignments.js';
import { registerGraphActions } from './graphActions.js';
import { knowledgePivot, pivotDimensions } from '../views/pivot.js';
import { storyCards, storyStream, storylineDetail } from '../views/storylineDetail.js';
import { registerStorylineEdits } from './storylineEdits.js';
import { lineSummary, loadKnowledgeProjection, type KnowledgeProjection } from '../views/projection.js';
import { inKnowledgeWorkspace } from './knowledge.js';

const kind = z.enum(['document', 'meeting_question', 'discussion']);
const common = z.object({
  workspaceId: z.string().uuid().optional(),
  scopeId: z.string().uuid().optional(),
  source: kind.optional(),
});
const listing = common.extend({
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(2147483647).default(0),
});
const pivot = common.extend({
  row: z.enum(pivotDimensions).default('subject'),
  col: z.enum(pivotDimensions).default('nodeType'),
});
const nodeDetail = common.extend({ kind });
const idOf = (req: FastifyRequest) => z.object({ id: z.string().min(1) }).parse(req.params).id;
function timeline(p: KnowledgeProjection) {
  const events = p.nodes.map((n) => ({
    key: sourceKey(n),
    kind: n.kind,
    id: n.id,
    title: n.title,
    at: n.at,
    lineKeys: n.lineKeys,
  }));
  const dated = events
    .filter((e) => Number.isFinite(Date.parse(e.at ?? '')))
    .sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!) || a.key.localeCompare(b.key));
  const lanes = p.lines.map((l) => ({ key: l.key, label: l.label }));
  const edges = p.lines.flatMap((l) =>
    inferLineCausality(
      l.members.map((m) => ({
        id: sourceKey(m),
        sourceId: m.id,
        role: m.kind === 'meeting_question' ? 'question' : 'evidence',
        at: p.nodeByKey.get(sourceKey(m))!.at,
      })),
    ).edges.map((e) => ({ ...e, lineKey: l.key })),
  );
  return {
    data: { lanes, events: dated, undated: events.filter((e) => !Number.isFinite(Date.parse(e.at ?? ''))), edges },
    meta: p.meta(p.nodes),
  };
}

export async function knowledgeViewRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);
  function register<T extends z.ZodRawShape>(
    path: string,
    schema: z.ZodObject<T>,
    read: (p: KnowledgeProjection, q: z.output<z.ZodObject<T>>, req: FastifyRequest, db: PoolClient, workspaceId: string) => unknown,
  ) {
    app.get(path, (req, reply) => {
      return inKnowledgeWorkspace(req, reply, async (db, ws) => {
        await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const query = schema.strict().parse(req.query);
        const { scopeId, source } = common.parse(query);
        if (
          scopeId &&
          !(await db.query('SELECT 1 FROM mn_scopes WHERE id=$1 AND workspace_id=$2', [scopeId, ws])).rows.length
        )
          return undefined;
        const projection = await loadKnowledgeProjection(db, ws, scopeId ?? null, source);
        return read(projection, query, req, db, ws);
      });
    });
  }
  registerGraphActions(app);
  registerStorylineEdits(app);
  register('/graph', common, async (p, _q, _req, db) => ({
    data: {
      domains: p.domains,
      subjects: p.subjects,
      topics: p.topics,
      groups: p.groups,
      lines: p.lines.map(lineSummary),
      diagnostics: p.counts,
      reviewCount: p.reviewCount,
      editing: {
        subjects: p.graphCatalog.subjects, domains: p.graphCatalog.domains,
        moveLine: await graphAssignmentsReady(db), moveDomain: await registrySubjectDomainReady(db),
      },
    },
    meta: p.meta(p.nodes),
  }));
  const stories = listing.extend({ tier: z.enum(['high', 'mid', 'low']).optional() });
  register('/storylines/stream', stories, (p, q) => storyStream(p, q));
  register('/storylines', stories, (p, q) => {
    const search = q.q?.toLocaleLowerCase();
    const matched = storyCards(p).filter((line) =>
      (!q.tier || line.signal.tier === q.tier) &&
      (!search || [line.label, line.topicLabel ?? '', ...line.subjectNames].some(s => s.toLocaleLowerCase().includes(search))),
    );
    const items = matched.slice(q.offset, q.offset + q.limit);
    const keys = new Set(items.map(l => l.key));
    return {
      data: { items, total: matched.length, limit: q.limit, offset: q.offset },
      meta: p.meta(p.lines.filter(l => keys.has(l.key)).flatMap(l => l.members)),
    };
  });
  register('/storylines/:id/detail', common, (p, q, req, db, ws) => {
    const key = idOf(req);
    const line = p.lines.find(l => l.key === key);
    if (line) return storylineDetail(db, ws, q.scopeId ?? null, p, line);
  });
  register('/storylines/:id', common, (p, _q, req) => {
    const id = idOf(req);
    const line = p.lines.find((l) => l.key === id);
    if (!line) return undefined;
    const keys = new Set(line.members.flatMap((m) => m.origins));
    return { data: { ...line, members: line.members.map(m => ({ ...m, title: p.nodeByKey.get(sourceKey(m))!.title })), origins: p.origins.filter((o) => keys.has(o.key)) }, meta: p.meta(line.members) };
  });
  register('/pivot', pivot, (p, q) => knowledgePivot(p, q.row, q.col));
  register('/timeline', common, timeline);
  register('/nodes', listing, (p, q) => {
    const matched = p.nodes.filter((n) => !q.q || n.id === q.q || n.title.toLowerCase().includes(q.q.toLowerCase()));
    const items = matched.slice(q.offset, q.offset + q.limit);
    return { data: { items, total: matched.length, limit: q.limit, offset: q.offset }, meta: p.meta(items) };
  });
  register('/nodes/:id', nodeDetail, (p, q, req) => {
    const n = p.nodeByKey.get(sourceKey({ kind: q.kind, id: idOf(req) }));
    return n && { data: n, meta: p.meta([n]) };
  });
}
