import type { StageRelation, StageEndpoint } from '../../content-library/index.js';
import { sourceLocator } from './actionSources.js';
import { eligibleSubject } from './scopeDiscovery.js';
import type { MeetingClue } from './subjectGrowth.js';

type Run = { workspace: string; meeting: string; runId?: string; at: string; title?: string };
export type SeriesFact = {
  workspace: string;
  meeting: string;
  at: string;
  name: string;
  entity: string;
  key: string;
  quote: string;
  direct: boolean;
};
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const revoked = /仅作参考|仅供参考|不参与|不涉及|终止合作|不再合作|退出合作|仅提及/;
const veto =
  /仅作参考|作为参考|仅供参考|不参与|不涉及|终止合作|不再合作|退出合作|仅提及|举例|例如|比如|竞品对比|备选/;

// A recurring named business subject can be a related party even when no
// commitment was assigned to it. Do not infer who pays, performs or owns a project.
export function organizationSeries(
  workspace: string,
  meetings: MeetingClue[],
  runs: Run[],
  facts: StageRelation[],
  endpoints: StageEndpoint[],
): SeriesFact[] {
  if (!workspace) return [];
  const docs = new Map(meetings.map((m) => [m.id, m]));
  const byId = new Map(facts.filter((f) => f.workspaceId === workspace).map((f) => [f.id, f]));
  const results: SeriesFact[] = [];
  for (const r of runs) {
    const m = docs.get(r.meeting);
    if (
      !m?.ingestedAt ||
      r.workspace !== workspace ||
      !r.at ||
      !r.runId ||
      r.at < m.ingestedAt ||
      !r.title ||
      veto.test(r.title)
    )
      continue;
    const title = norm(r.title);
    const local = endpoints.filter(
      (e) =>
        e.workspaceId === workspace &&
        e.meetingId === m.id &&
        e.entity &&
        e.name?.length >= 3 &&
        title.includes(norm(e.name)) &&
        byId.get(e.id)?.runId === r.runId,
    );
    if (!local.length) continue;
    const text = m.text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
    const body = norm(text)
      .split(/[。!?;\n]/)
      .map((t) => t.trim());
    const visible = sourceLocator(text);
    const original = text === m.text ? visible : sourceLocator(m.text);
    for (const e of local) {
      const f = byId.get(e.id)!;
      if (
        e.side !== 'subject' ||
        !['company', 'organization'].includes(e.entityType) ||
        !e.id ||
        !f.createdAt ||
        f.createdAt < m.ingestedAt ||
        f.createdAt > r.at ||
        f.meetingId !== m.id ||
        f.subject !== e.name ||
        !f.quote ||
        f.quote !== e.quote ||
        !f.predicate ||
        !f.object
      )
        continue;
      const n = norm(e.name);
      if (
        !eligibleSubject(n, title, title) ||
        local.some((x) => norm(x.name) === n && (x.entity !== e.entity || x.entityType !== e.entityType))
      )
        continue;
      const lines = body.filter((t) => t.includes(n) && !t.includes(title) && t.length >= n.length + 4);
      if (
        new Set(lines.filter((t) => !veto.test(t) && eligibleSubject(n, t, t))).size < 2 ||
        body.some((t) => t.includes(n) && revoked.test(t))
      )
        continue;
      const hit = visible(f.quote, f.turns);
      if (!hit || original(f.quote, f.turns)?.turn !== hit.turn || veto.test(f.quote)) continue;
      results.push({
        workspace,
        meeting: m.id,
        at: r.at,
        name: e.name,
        entity: e.entity,
        key: f.id,
        quote: f.quote,
        direct: eligibleSubject(n, norm(f.quote), f.quote),
      });
    }
  }
  return results;
}
