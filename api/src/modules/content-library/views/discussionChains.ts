import { matchingRules, ruleStorageReady, rulesForWorkspace } from '../timeline/rules.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { KnowledgeProjection } from './projection.js';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}
function items(value: unknown) {
  return Array.isArray(value) ? value : [];
}
function texts(value: unknown, field?: string) {
  return items(value)
    .map((x) => (typeof x === 'string' ? text(x) : field ? text(record(x)[field]) : ''))
    .filter(Boolean);
}

function event(raw: unknown, ordinal: number) {
  const e = record(raw),
    ms = Date.parse(text(e.date)),
    cause = record(e.causation);
  const viewpoints = items(e.newViewpoints)
    .map(record)
    .map((v) => ({ author: text(v.author), content: text(v.content), stance: text(v.stance) }))
    .filter((v) => v.content);
  const review = record(e.expertReview);
  const expertReview = text(review.comment)
    ? { author: text(review.author), comment: text(review.comment) }
    : null;
  const tracking = items(e.decisionTracking)
    .map(record)
    .filter((t) => text(t.decision))
    .map((t) => ({
      decision: text(t.decision),
      rationale: text(t.rationale),
      expectedOutcome: text(t.expectedOutcome),
      actualOutcome: text(t.actualOutcome),
      expectedDate: text(t.expectedDate),
      verifiedDate: text(t.verifiedDate),
    }));
  const result = {
    ordinal,
    expertReview,
    tracking,
    at: Number.isFinite(ms) ? new Date(ms).toISOString() : null,
    event: text(e.event),
    summary: text(e.summary),
    facts: texts(e.newFacts),
    decisions: texts(e.newDecisions, 'content'),
    actions: texts(e.newActions, 'content'),
    viewpoints,
    causedBy: texts(cause.causedBy),
    ledTo: texts(cause.ledTo),
    perspectiveShift: text(e.perspectiveShift),
    tension: text(e.tension),
  };
  const hasText = [result.event, result.summary, result.perspectiveShift, result.tension].some(Boolean);
  const hasEvidence = [
    result.facts,
    result.decisions,
    result.actions,
    result.viewpoints,
    result.causedBy,
    result.ledTo,
    tracking,
  ].some((values) => values.length > 0);
  return hasText || hasEvidence || expertReview ? result : null;
}

async function discussions(db: StorylineQueryClient, ws: string, p: KnowledgeProjection) {
  const rules = await rulesForWorkspace(db, ws);
  const visible = new Map(p.nodes.filter((n) => n.kind === 'discussion').map((n) => [n.id, n]));
  const rows = visible.size
    ? (
        await db.query(
          `SELECT id, metadata->'discussion' AS discussion FROM assets
    WHERE workspace_id=$1 AND source_kind='discussion' AND id=ANY($2::text[])
      AND confidentiality='public' AND is_hidden IS NOT TRUE AND is_deleted IS NOT TRUE
      AND coalesce(metadata->'discussion'->>'isDM','false') <> 'true' ORDER BY id`,
          [ws, [...visible.keys()]],
        )
      ).rows
    : [];
  const nodes = rows.map((r) => {
    const n = visible.get(r.id)!,
      source = record(r.discussion);
    const fields = [
      n.title,
      text(source.description),
      text(source.summary),
      ...texts(source.tags),
      ...texts(source.keywords),
    ];
    return {
      id: n.id,
      title: n.title,
      groupId: n.groupId,
      signalTier: n.signalTier,
      lineKeys: n.lineKeys,
      ruleIds: matchingRules(rules, n.groupId, fields),
      rawEntries: items(source.timeline),
    };
  });
  return { rules, nodes };
}

export async function discussionChains(db: StorylineQueryClient, ws: string, p: KnowledgeProjection) {
  const { rules, nodes } = await discussions(db, ws, p);
  const labels = new Map(p.lines.map((l) => [l.key, l.label]));
  const chains = nodes.flatMap(({ rawEntries, ...n }) => {
    const entries = rawEntries
      .map(event)
      .filter((e) => e !== null)
      .sort((a, b) =>
        a.at && b.at
          ? a.at.localeCompare(b.at) || a.ordinal - b.ordinal
          : a.at
            ? -1
            : b.at
              ? 1
              : a.ordinal - b.ordinal,
      );
    return entries.length
      ? [{ ...n, lines: n.lineKeys.map((key) => ({ key, label: labels.get(key)! })), entries }]
      : [];
  });
  return {
    data: { chains, rules: rules.filter((r) => r.enabled).map((r) => ({ id: r.id, name: r.name })) },
    meta: p.meta(chains.map((c) => ({ kind: 'discussion', id: c.id }))),
  };
}
export async function discussionRuleView(db: StorylineQueryClient, ws: string, p: KnowledgeProjection) {
  const { rules, nodes } = await discussions(db, ws, p);
  const editable = await ruleStorageReady(db);
  const groups = [...new Set(nodes.flatMap((n) => n.groupId ?? []))].sort();
  return {
    data: {
      editable,
      groups,
      rules: rules.map((r) => ({
        ...r,
        matches: nodes
          .filter((n) => n.ruleIds.includes(r.id))
          .map((n) => ({
            id: n.id,
            title: n.title,
            hasTimeline: n.rawEntries.some((e, i) => event(e, i) !== null),
          })),
      })),
    },
    meta: p.meta(p.nodes, rules.map(r => ({ updated_at: r.updatedAt }))),
  };
}
