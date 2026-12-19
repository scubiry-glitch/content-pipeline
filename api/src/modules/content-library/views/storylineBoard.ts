import type { BusinessEdge } from '../../meeting-notes/index.js';
import { businessBriefs } from '../storylines/businessBrief.js';
import { storylineIssueModel } from '../../../config/storylineIssues.js';
import { matchIssues, type IssueHint } from '../storylines/issueGrouping.js';
import { encodeIssues } from '../storylines/issueEncoder.js';
import { resolveLine } from '../storylines/identity.js';
import { actionLinks } from '../storylines/actionLinks.js';
import { sourceKey } from '../storylines/aggregation.js';
import { summarizeLine } from '../storylines/changes.js';
import { digest, type LineFact } from '../storylines/issues.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { KnowledgeProjection } from './projection.js';

type LineRef = {
  lineId: string;
  key: string;
  label: string;
  ids: string[];
  decisionLinks?: { id: string; priorId: string; rel: string }[];
};
const idOf = (fact: LineFact) => fact.kind + ':' + fact.id;
// 标题只用于分组。引用限定在主线中，旧地址只从仍可见的决策重建。
function issueReference(lineId: string, sources: LineFact[], current: Set<string>) {
  const decisions = sources
    .filter((s) => s.kind === 'decision')
    .sort(
      (a, b) =>
        Number(current.has(b.id)) - Number(current.has(a.id)) ||
        (b.at ?? '').localeCompare(a.at ?? '') ||
        a.id.localeCompare(b.id),
    );
  if (!decisions.length) return {};
  const [issueId, ...issueAliases] = decisions.map((s) => 'issue:' + digest([lineId, s.id]));
  return { issueId, issueAliases };
}

export function buildBoard(
  lines: LineRef[],
  raw: LineFact[],
  now: Date,
  since?: string,
  signalDecisions?: ReadonlyMap<string, string>,
  matcher?: import('../storylines/issueGrouping.js').IssueMatcher,
  edges?: BusinessEdge[],
  includeUnassigned = true,
) {
  // 消歧字段只供内部使用，不进入证据和版本摘要。
  const hints = new Map(raw.map((f) => [idOf(f), f]));
  const byId = new Map<string, LineFact>(raw.map(({ agendaId, blockedLink, ...fact }) => [idOf(fact), fact]));
  const briefFor = edges ? businessBriefs(byId, edges, now, since) : undefined;
  const assigned = new Set<string>();
  const related = new Map<string, string[]>();
  for (const f of raw) {
    const id = f.implements ?? f.related ?? f.supersedes;
    if (!id) continue;
    const decision = 'decision:' + id;
    if (!byId.has(decision)) continue;
    const from = f.supersedes ? idOf(f) : decision,
      to = f.supersedes ? decision : idOf(f);
    if (!related.has(from)) related.set(from, []);
    related.get(from)!.push(to);
  }
  const items = lines
    .flatMap(({ ids, decisionLinks: links, ...line }) => {
      const keys = new Set(ids.filter((k) => byId.has(k)));
      for (const k of keys) for (const other of related.get(k) ?? []) keys.add(other);
      if (!keys.size) return [];
      // 主线成员确定之后才恢复信号关系，不能沿关系扩展主线或暴露线外决策。
      const facts = [...keys].sort().map((k) => {
        const fact = byId.get(k)!;
        const id = signalDecisions?.get(k);
        if (!id || !fact.meetingId || !keys.has('decision:' + id)) return fact;
        const decision = byId.get('decision:' + id);
        return decision?.meetingId === fact.meetingId ? { ...fact, related: id } : fact;
      });
      for (const key of keys) assigned.add(key);
      const decisionLinks = (links ?? []).filter(
        (edge) => keys.has('decision:' + edge.id) && keys.has('decision:' + edge.priorId),
      );
      const summary = summarizeLine(facts, now, since, undefined, matcher);
      const current = new Set(summary.current.map((f) => f.id));
      const brief = briefFor?.(
        summary.issues.flatMap((i) => i.facts),
        current,
      );
      if (brief?.lastEvent && Date.parse(brief.lastEvent) > (Date.parse(summary.lastChange ?? '') || 0)) {
        summary.lastChange = brief.lastEvent;
        if (now.getTime() - Date.parse(brief.lastEvent) < 30 * 86400000) summary.stalled = false;
      }
      const issues = summary.issues.map((issue) => ({
        ...issue,
        brief: briefFor?.(issue.facts, current),
        ...issueReference(
          line.lineId,
          issue.facts.flatMap((f) => f.sources),
          current,
        ),
      }));
      const urgency = summary.attention.some((f) => f.reasons.includes('pending'))
        ? 3
        : summary.attention.length
          ? 2
          : summary.stalled
            ? 1
            : 0;
      return [
        {
          ...line,
          ...summary,
          ...(decisionLinks.length ? { decisionLinks } : {}),
          brief,
          version: brief?.events.length
            ? digest([summary.version, decisionLinks, brief.events, brief.context])
            : decisionLinks.length
              ? digest([summary.version, decisionLinks])
              : summary.version,
          issues,
          urgency,
          sourceCount: keys.size,
          meetingCount: new Set(facts.flatMap((f) => f.meetingId ?? [])).size,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.urgency - a.urgency ||
        (b.lastChange ?? '').localeCompare(a.lastChange ?? '') ||
        a.lineId.localeCompare(b.lineId),
    );
  const unassigned = !includeUnassigned ? [] : [...byId]
    .filter(([key]) => !assigned.has(key))
    .map(([, fact]) => fact)
    .sort((a, b) => idOf(a).localeCompare(idOf(b)));
  const followUps = actionLinks(
    unassigned.map((f) => hints.get(idOf(f))!),
    raw,
  );
  const alreadyShown = new Set(
    followUps.flatMap((g) =>
      g.actions.map((a) => ['decision:' + g.decisionId, 'commitment:' + a.id].sort().join('|')),
    ),
  );
  const reviewIssues =
    matcher?.review(unassigned).filter((g) => !alreadyShown.has(g.sources.join('|'))) ?? [];
  const unassignedBrief = briefFor?.(unassigned);
  const version = digest([
    ...(unassignedBrief?.events.length ? [unassignedBrief.events, unassignedBrief.context] : []),
    ...(reviewIssues.length ? [reviewIssues] : []),
    followUps,
    items.map((l) => [l.lineId, l.label, l.version]),
    unassigned,
  ]);
  return {
    version,
    unassignedBrief,
    reviewIssues,
    followUps,
    items,
    unassigned,
    totals: {
      sources: byId.size,
      assigned: assigned.size,
      actions: [...byId.values()].filter((f) => f.kind === 'commitment').length,
    },
  };
}

export async function readBoard(
  db: StorylineQueryClient,
  ws: string,
  p: KnowledgeProjection,
  q: { scopeId?: string; since?: string; limit: number; offset: number; first?: string; source?: string; singleLine?: boolean },
  modelRoot = storylineIssueModel(),
) {
  const { readStorylineLedger, readIssueLinks, readBusinessRelations } = await import(
    '../../meeting-notes/index.js'
  );
  const ledger = await readStorylineLedger(db, ws, q.scopeId ?? null);
  const signalMeetings = [...new Set(p.nodes.flatMap((n) => n.meetingId ?? []))];
  const allowed = new Set(
    signalMeetings.length
      ? (
          await db.query(
            `SELECT id FROM assets WHERE workspace_id=$1 AND id=ANY($2::text[])
   AND is_deleted IS NOT TRUE AND is_hidden IS NOT TRUE AND confidentiality IN ('public','internal')
   AND metadata->>'archived' IS DISTINCT FROM 'true'`,
            [ws, signalMeetings],
          )
        ).rows.map((a) => a.id)
      : [],
  );
  const sources = new Map<string, string>();
  const reasons = new Map<string, string>();
  const direct = p.lines.length===1 && p.lines[0].key.startsWith('angle:')
    ? new Set(p.nodes.map(n=>(n.kind==='meeting_question'?'question':n.signalType)+':'+n.id)) : undefined;
  const visibleLedger = ledger.filter(f=>!direct||direct.has(idOf(f))).filter(
    (f) =>
      !q.source ||
      (q.source === 'meeting_question'
        ? f.kind === 'question'
        : q.source === 'meeting_signal' && f.kind !== 'question' && f.kind !== 'risk'),
  );
  const agendaIds = new Map(
    p.nodes
      .filter((n) => n.kind === 'meeting_signal' && n.agendaId)
      .map((n) => [n.signalType + ':' + n.id, n.agendaId]),
  );
  const raw: LineFact[] = visibleLedger.map((f) => ({ ...f, agendaId: agendaIds.get(idOf(f)) }));
  const visibleIds = new Set(visibleLedger.map(idOf));
  for (const node of p.nodes) {
    const kind =
      node.kind === 'meeting_question'
        ? 'question'
        : node.kind === 'meeting_signal'
          ? node.signalType
          : node.kind;
    if (!kind || (node.kind === 'meeting_signal' && (!node.meetingId || !allowed.has(node.meetingId))))
      continue;
    if (['decision', 'question', 'commitment'].includes(kind) && !visibleIds.has(kind + ':' + node.id))
      continue;
    if (node.reviewReason) reasons.set(kind + ':' + node.id, node.reviewReason);
    sources.set(sourceKey(node), kind + ':' + node.id);
    if (kind !== 'decision' && kind !== 'question' && kind !== 'commitment')
      raw.push({ kind, id: node.id, text: node.title, at: node.at, meetingId: node.meetingId });
  }
  const lines = p.lines.map((l) => ({
    key: l.key,
    label: l.label,
    lineId: l.lineId,
    decisionLinks: l.decisionLinks,
    ids: l.members.flatMap((m) => sources.get(sourceKey(m)) ?? []),
  }));
  const hints = new Map<string, IssueHint>();
  for (const f of raw) {
    const hint = p.issueHints?.get(idOf(f));
    if (hint) hints.set(idOf(f), { ...hint, blocked: hint.blocked || f.blockedLink });
  }
  const eligible = new Set([...hints].filter(([, h]) => !h.blocked).map(([key]) => key));
  const links = p.growth ? await readIssueLinks(db, ws, eligible) : new Map<string, string[]>();
  const encoding = await encodeIssues(
    ws,
    p.growth ? modelRoot : undefined,
    raw.filter((f) => eligible.has(idOf(f))).map((f) => f.text),
  );
  for (const f of raw) {
    const hint = hints.get(idOf(f));
    if (!hint) continue;
    hint.links = links.get(idOf(f));
    hint.vector = encoding.vectors.get(f.text);
  }
  const edges = p.growth
    ? await readBusinessRelations(
        db,
        ws,
        q.scopeId ?? null,
        raw.flatMap((f) => {
          const hint = hints.get(idOf(f));
          if (
            !f.meetingId ||
            hint?.blocked ||
            f.blockedLink ||
            (!hint && f.kind !== 'risk' && f.state !== 'superseded')
          )
            return [];
          return [{ ...f, meetingId: f.meetingId, project: hint?.project }];
        }),
      )
    : undefined;
  const board = buildBoard(
    lines,
    raw,
    new Date(),
    q.since,
    p.signalDecisions,
    p.growth ? matchIssues(raw, hints) : undefined,
    edges,
    !q.singleLine,
  );
  const resolution = q.first ? resolveLine(ws, p.lines, q.first, p.aliases) : undefined;
  const first = board.items.findIndex((i) => i.key === resolution?.line?.key);
  const choices = resolution?.choices?.flatMap((key) =>
    board.items.filter((i) => i.key === key).map((i) => ({ lineId: i.lineId, label: i.label })),
  );
  if (first > 0) board.items.unshift(...board.items.splice(first, 1));
  const total = board.items.length;
  const included = q.singleLine
    ? new Set(board.items.flatMap(item => item.issues.flatMap(issue => issue.facts.flatMap(f => f.sources.map(idOf)))))
    : null;
  const meetings = new Set(raw.flatMap((f) => f.meetingId ?? []));
  const profiles = (p.profiles ?? []).flatMap((profile) => {
    const history = profile.history.filter((h) => meetings.has(h.meetingId));
    return history.length ? [{ id: profile.id, name: profile.name, history }] : [];
  });
  return {
    data: {
      ...board,
      issueMode: p.growth ? encoding.mode : undefined,
      availability: p.availability,
      choices,
      unassigned: board.unassigned.map((f) => ({ ...f, reviewReason: reasons.get(idOf(f)) })),
      profiles,
      total,
      items: board.items.slice(q.offset, q.offset + q.limit),
    },
    meta: p.meta(
      p.nodes.filter(n => included ? included.has(sources.get(sourceKey(n)) ?? '') : sources.has(sourceKey(n))),
      visibleLedger.filter(f => !included || included.has(idOf(f))).map(f => ({ updated_at: f.updated })),
    ),
  };
}

export async function readLineExecution(
  db: StorylineQueryClient,
  ws: string,
  p: KnowledgeProjection,
  ref: string,
  q: { scopeId?: string; source?: string; since?: string },
) {
  const { line, choices } = resolveLine(ws, p.lines, ref, p.aliases);
  if (!line) return choices.length ? { data: { choices }, meta: p.meta([]) } : undefined;
  // 与总账使用相同的词频、关系上下文和证据版本。只限制要汇总的线，不能提前裁剪证据。
  const scoped = { ...p, lines: [line] };
  const board = await readBoard(db, ws, scoped, { ...q, singleLine: true, limit: 1, offset: 0 });
  const item = board.data.items.find(item => item.key === line.key) ?? null;
  return { data: { line: item }, meta: board.meta };
}
