import { freezeStack, type Proposal } from './meeting-stack.js';
type Grade = Parameters<typeof freezeStack>[0];
type Input = Pick<Grade, 'workspace' | 'docs' | 'catalog'> & { base: Record<'first' | 'back', Proposal[]> };
type Feedback = Pick<Grade, 'refs' | 'deny'> & {
  sources?: Awaited<ReturnType<typeof import('./meeting-reference-sources.js').readSources>>;
};
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// All meeting-level feedback is read after competing choices and late
// catalog entries have been resolved. The post-hoc veto can only remove.
export async function feedbackFreeReport(x: Input, load: () => Promise<Feedback>) {
  const { workspace, docs, catalog } = x;
  const blind = { workspace, docs, catalog, roots: new Set<string>(), refs: [], deny: new Set<string>() };
  const freeze = (pass: 'first' | 'back') =>
    freezeStack(blind, [{ name: pass, rows: x.base[pass] }], pass === 'first');
  const first = freeze('first'),
    back = freeze('back');
  const { refs, deny, sources = [] } = await load();
  const grade = freezeStack({ ...blind, refs, deny }, [], false);
  const denied = (id: string, scope: string) => deny.has(id + ':' + scope);
  const score = (pass: typeof first) => {
    const rejected = { project: 0, client: 0, novel: 0, meetings: 0 };
    const discovery = { hit: 0, different: 0, unknown: 0, absent: 0, ambiguous: 0 };
    const meetings = new Set<string>(),
      families = new Set<string>(),
      subjects = new Set<string>();
    const matched = { canonical: 0, later: 0, reviewed: 0 };
    const allowed: typeof pass.kept = new Map();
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
    return {
      raw: grade.score(pass.kept),
      rejected,
      afterVeto: grade.score(allowed),
      discovery,
      matched: { ...matched, meetings: meetings.size, families: families.size, subjects: subjects.size },
    };
  };
  return { total: first.docs.size, first: score(first), back: score(back) };
}
