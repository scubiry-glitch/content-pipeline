import { prepareFollowups } from './meeting-followup-scope.js';
import { prepareGaps, type GapEvidence } from './meeting-project-gaps.js';
import { freezeStack, type Proposal } from './meeting-stack.js';
type Grade = Parameters<typeof freezeStack>[0];
type Input = Pick<Grade, 'workspace' | 'docs' | 'catalog'> & { base: Record<'first' | 'back', Proposal[]> };
type Feedback = Pick<Grade, 'refs' | 'deny'> & {
  sources?: Awaited<ReturnType<typeof import('./meeting-reference-sources.js').readSources>>;
};
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// Fix one representative before reading results. A later upload may make
// its own prediction, but cannot improve the score of the original upload.
function firstVersions(docs: Iterable<Input['docs'][number]>) {
  const groups = new Map<string, Input['docs']>();
  for (const doc of docs) {
    const family = doc.family || doc.id;
    const members = groups.get(family) ?? [];
    members.push(doc);
    groups.set(family, members);
  }
  const ids = new Set<string>();
  const independent = { total: groups.size, undated: 0, tied: 0 };
  for (const members of groups.values()) {
    if (members.some((m) => !m.when)) {
      independent.undated++;
      continue;
    }
    members.sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
    if (members[1]?.when === members[0].when) independent.tied++;
    ids.add(members[0].id);
  }
  return { independent, ids };
}

// All meeting-level feedback is read after competing choices and late
// catalog entries have been resolved. The post-hoc veto can only remove.
export async function feedbackFreeReport(x: Input, load: () => Promise<Feedback>, evidence?: GapEvidence) {
  const { workspace, catalog } = x;
  const docs = x.docs.map((d) => ({ ...d }));
  const blind = { workspace, docs, catalog, roots: new Set<string>(), refs: [], deny: new Set<string>() };
  const freeze = (pass: 'first' | 'back') =>
    freezeStack(blind, [{ name: pass, rows: x.base[pass] }], pass === 'first');
  const first = freeze('first'),
    back = freeze('back');
  const { independent, ids } = firstVersions(first.docs.values());
  const gaps = evidence && prepareGaps(workspace, first.docs, ids, catalog, evidence, independent.undated);
  const followups = evidence && prepareFollowups(workspace, ids, evidence, first, back);
  const { refs, deny, sources = [] } = await load();
  const grade = freezeStack({ ...blind, refs, deny }, [], false);
  const denied = (id: string, scope: string) => deny.has(id + ':' + scope);
  const score = (pass: typeof first, allowed: typeof first.kept) => {
    const rejected = { project: 0, client: 0, novel: 0, meetings: 0 };
    const discovery = { hit: 0, different: 0, unknown: 0, absent: 0, ambiguous: 0 };
    const meetings = new Set<string>(),
      families = new Set<string>(),
      subjects = new Set<string>();
    const matched = { canonical: 0, later: 0, reviewed: 0 };
    for (const [meeting, picks] of pass.kept) {
      const safe = picks.filter((p) => {
        if (!p.novel) {
          if (!denied(meeting, p.id)) return true;
          rejected[p.kind]++;
          return false;
        }
        // Inspect the current directory only to audit future collisions. A
        // discovery never becomes an existing-scope hit in either score.
        const name = p.id.slice(('new:' + p.kind + ':').length);
        const matches = catalog.filter(
          (s) =>
            s.workspace === workspace &&
            s.kind === p.kind &&
            [s.name, ...(s.aliases ?? [])].some((n) => norm(n) === name),
        );
        if (matches.some((s) => denied(meeting, s.id))) {
          rejected.novel++;
          return false;
        }
        if (!matches.length) discovery.absent++;
        else if (matches.length > 1 || matches[0].status !== 'active') discovery.ambiguous++;
        else {
          const same = grade.refs.filter((r) => r.meetingId === meeting && r.kind === p.kind);
          const target = matches[0];
          if (!same.length) discovery.unknown++;
          else if (!same.some((r) => r.scopeId === target.id)) discovery.different++;
          else {
            discovery.hit++;
            const doc = pass.docs.get(meeting)!;
            meetings.add(meeting);
            families.add(doc.family ?? meeting);
            subjects.add(target.id);
            if (name === norm(target.name)) matched.canonical++;
            if (doc.when && target.createdAt && target.createdAt > doc.when) matched.later++;
            if (
              sources.some(
                (s) =>
                  s.workspace === workspace &&
                  s.meetingId === meeting &&
                  s.kind === p.kind &&
                  s.scopeId === target.id &&
                  (s.source === 'accept' || s.source === 'replace'),
              )
            )
              matched.reviewed++;
          }
        }
        return true;
      });
      if (safe.length < picks.length) rejected.meetings++;
      if (safe.length) allowed.set(meeting, safe);
    }
    const links = pass === first ? followups?.first : followups?.back;
    return {
      ...(links && { followups: links(grade.refs, deny) }),
      ...(gaps && { gaps: gaps(pass === first, allowed, grade.refs, deny, sources, pass.kept) }),
      raw: grade.score(pass.kept),
      rejected,
      afterVeto: grade.score(allowed),
      earliest: grade.score(new Map([...allowed].filter(([id]) => ids.has(id)))),
      discovery,
      matched: { ...matched, meetings: meetings.size, families: families.size, subjects: subjects.size },
    };
  };
  const initial: typeof first.kept = new Map();
  const final: typeof back.kept = new Map();
  const firstScore = score(first, initial);
  const backScore = score(back, final);
  // Compare coverage, not label equality. Undated families have no representative.
  const transitions = { both: 0, firstOnly: 0, backOnly: 0, neither: 0, backOnlyWithPriorScope: 0 };
  const created = new Map(catalog.filter((s) => s.workspace === workspace).map((s) => [s.id, s.createdAt]));
  for (const id of ids) {
    const picks = final.get(id);
    if (initial.has(id)) transitions[picks ? 'both' : 'firstOnly']++;
    else if (!picks) transitions.neither++;
    else {
      transitions.backOnly++;
      const when = first.docs.get(id)!.when;
      if (picks.some((p) => {
        const at = created.get(p.id);
        return !p.novel && at && at < when;
      })) transitions.backOnlyWithPriorScope++;
    }
  }
  return { total: first.docs.size, independent, transitions, first: firstScore, back: backScore };
}
