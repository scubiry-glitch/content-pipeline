import {
  resolveTeam,
  type Assignment,
  type matchResponsibilities,
} from '../../src/modules/meeting-notes/scope/responsibilityMatch.js';
import type { BusinessScope } from '../../src/modules/meeting-notes/scope/businessScope.js';
type Ref = { meetingId: string; scopeId: string; kind: string };
type Docs = Parameters<typeof matchResponsibilities>[1];
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

// Freeze all choices before revealing any membership. The closest meeting
// test scores a pair and must never be treated as a successful scope tag.
export function responsibilityReport(
  ws: string,
  docs: Docs,
  catalog: (BusinessScope & { createdAt?: string })[],
  deny: ReadonlySet<string>,
  coverage: { first: Set<string>; back: Set<string> },
  frozen: Awaited<ReturnType<typeof matchResponsibilities>>,
  refs: Ref[],
  holdout: string[],
  feedback: Parameters<typeof resolveTeam>[4] = [],
) {
  const byId = new Map(docs.filter((d) => d.workspace === ws).map((d) => [d.id, d]));
  const labels = new Map<string, Set<string>>();
  for (const r of refs) {
    if (!byId.has(r.meetingId) || r.kind !== 'project' || deny.has(r.meetingId + ':' + r.scopeId)) continue;
    const ids = labels.get(r.meetingId) ?? new Set<string>();
    ids.add(r.scopeId);
    labels.set(r.meetingId, ids);
  }
  const actual = (m: string) => (labels.get(m)?.size === 1 ? [...labels.get(m)!][0] : undefined);
  const project = (m: string) => catalog.find((s) => s.id === actual(m) && s.kind === 'project');
  type ReportRow = Assignment & { assisted?: string };
  function metrics(rows: ReportRow[]) {
    const count = (fn: (r: Assignment) => unknown) => rows.filter(fn).length;
    const same = (r: Assignment) =>
      !!actual(r.meeting) && r.peers.some((p) => actual(p.source) === actual(r.meeting));
    const other = (r: Assignment) =>
      !!actual(r.meeting) && r.peers.some((p) => actual(p.source) && actual(p.source) !== actual(r.meeting));
    function tally(
      field:
        | 'nearest'
        | 'aligned'
        | 'supported'
        | 'team'
        | 'repeated'
        | 'checked'
        | 'closest'
        | 'crew'
        | 'crewWork'
        | 'crewName'
        | 'assisted',
    ) {
      const data = { selected: 0, hit: 0, conflict: 0, unknown: 0, ambiguous: 0, projects: 0 };
      const matched = new Set<string>();
      for (const r of rows) {
        if (!r[field]) continue;
        const pair = field === 'closest' || field === 'crew' || field === 'crewWork';
        const prediction = pair ? actual(r[field]!) : r[field];
        const label = actual(r.meeting);
        data.selected++;
        if ((labels.get(r.meeting)?.size ?? 0) > 1 || (pair && (labels.get(r[field]!)?.size ?? 0) > 1))
          data.ambiguous++;
        else if (!prediction || !label) data.unknown++;
        else if (prediction !== label) data.conflict++;
        else {
          data.hit++;
          matched.add(label);
        }
      }
      data.projects = matched.size;
      return data;
    }
    return {
      total: rows.length,
      withActor: count((r) => r.actions),
      peer: count((r) => r.peers.length),
      same: count(same),
      competing: count((r) => same(r) && other(r)),
      paired: count((r) => r.peers.some((p) => p.owners >= 2)),
      pairedSame: count(
        (r) =>
          actual(r.meeting) && r.peers.some((p) => p.owners >= 2 && actual(p.source) === actual(r.meeting)),
      ),
      linkable: count((r) => actual(r.meeting) && r.peers.some((p) => p.project === actual(r.meeting))),
      justified: count(
        (r) =>
          actual(r.meeting) &&
          r.peers.some((p) => p.project === actual(r.meeting) && p.project === actual(p.source)),
      ),
      several: count((r) => r.multiple),
      closest: tally('closest'),
      crew: tally('crew'),
      crewWork: tally('crewWork'),
      crewName: tally('crewName'),
      assisted: tally('assisted'),
      nearest: tally('nearest'),
      aligned: tally('aligned'),
      supported: tally('supported'),
      team: tally('team'),
      repeated: tally('repeated'),
      checked: tally('checked'),
    };
  }
  function phase(first: boolean) {
    const covered = first ? coverage.first : coverage.back;
    const predictions = new Map((first ? frozen.first : frozen.back).map((r) => [r.meeting, r]));
    const scopes = catalog.map((s) => ({ ...s, workspace: ws }));
    const rows: ReportRow[] = [...byId.keys()]
      .filter((m) => !covered.has(m))
      .map((m) => {
        const r = predictions.get(m);
        if (!r) return { meeting: m, actions: 0, peers: [], multiple: false };
        return { ...r, assisted: resolveTeam(ws, r, docs, scopes, feedback, deny, first, holdout) };
      });
    const noMention = rows.filter((r) => {
      const p = project(r.meeting);
      if (!p) return false;
      const text = norm(byId.get(r.meeting)!.text);
      return ![p.name, ...(p.aliases ?? [])].some((a) => norm(a) && text.includes(norm(a)));
    });
    const available = noMention.filter(
      (r) =>
        !first ||
        (!!project(r.meeting)?.createdAt && project(r.meeting)!.createdAt! < byId.get(r.meeting)!.when),
    );
    const all = metrics(rows);
    return {
      baseline: covered.size,
      simulated: covered.size + all.checked.selected,
      all,
      noMention: metrics(noMention),
      available: metrics(available),
      held: metrics(rows.filter((r) => holdout.includes(r.meeting))),
    };
  }
  return { total: byId.size, first: phase(true), back: phase(false) };
}
