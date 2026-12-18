import { sourceKey, type AggregateLine, type Evidence } from './aggregation.js';

// An agenda match is weaker than an explicit edge. Only registered project
// contexts and original formal members can supply an agenda anchor.
function agendaKey(node: Evidence) {
  if (!node.agendaId || !node.project || node.project.startsWith('pending:') || node.projectConflict) return;
  const label = node.agenda?.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  if (label && label.length >= 6 && label.length <= 80) return JSON.stringify([node.project, label]);
}
export function extendAnchors(
  anchors: AggregateLine[],
  candidates: Evidence[],
  blocked: (line: AggregateLine, node: Evidence) => boolean = () => false,
  families: ReadonlyMap<string, string> = new Map(),
) {
  if (!candidates.length) return { lines: anchors, pending: candidates, joined: new Set<string>() };
  const lines = anchors.map((l) => ({ ...l, members: [...l.members] }));
  type Owner = { line: AggregateLine; node: Evidence };
  const known = new Map<string, Owner | null>();
  const remember = (line: AggregateLine, node: Evidence) => {
    if (node.kind !== 'meeting_signal' || node.signalType !== 'decision') return;
    if (known.has(node.id) || node.projectConflict || !node.meetingId || blocked(line, node))
      known.set(node.id, null);
    else known.set(node.id, { line, node });
  };
  const agendas = new Map<string, Owner[]>();
  for (const line of lines)
    for (const { node } of line.members) {
      remember(line, node);
      const key = agendaKey(node);
      if (!key || !line.fixed || !node.meetingId) continue;
      if (!agendas.has(key)) agendas.set(key, []);
      agendas.get(key)!.push({ line, node });
    }
  const joined = new Set<string>();
  const family = (id: string) => families.get(id) ?? id;
  const ordered = [...candidates].sort(
    (a, b) => (a.at ?? '').localeCompare(b.at ?? '') || sourceKey(a).localeCompare(sourceKey(b)),
  );
  function attach(node: Evidence, owners: (Owner | null | undefined)[], local: boolean) {
    if (!owners.length || !node.meetingId || node.projectConflict) return;
    let line: AggregateLine | undefined;
    for (const owner of owners) {
      if (!owner || (line && line !== owner.line)) return;
      const prior = owner.node;
      if (!prior.meetingId || prior.project !== node.project) return;
      if (local) {
        if (prior.meetingId !== node.meetingId) return;
      } else if (
        family(prior.meetingId) === family(node.meetingId) ||
        !(Date.parse(prior.at ?? '') < Date.parse(node.at ?? ''))
      )
        return;
      line = owner.line;
    }
    if (!line || !line.fixed || blocked(line, node)) return;
    line.members.push({ node, origins: [line.key] });
    joined.add(sourceKey(node));
    remember(line, node);
  }
  for (const node of ordered) {
    if (node.predecessors?.length) {
      if (node.kind === 'meeting_signal' && node.signalType === 'decision')
        attach(
          node,
          node.predecessors.map((p) => known.get(p.id)),
          false,
        );
      continue;
    }
    const key = agendaKey(node);
    if (!key || node.decision) continue;
    const matches = agendas.get(key);
    if (!matches || matches.some((m) => m.line !== matches[0].line)) continue;
    const previous = matches.find(
      (m) =>
        !blocked(m.line, m.node) &&
        m.node.meetingId &&
        node.meetingId &&
        family(m.node.meetingId) !== family(node.meetingId) &&
        Date.parse(m.node.at ?? '') < Date.parse(node.at ?? ''),
    );
    if (previous) attach(node, [previous], false);
  }
  for (const node of ordered)
    if (node.decision && !joined.has(sourceKey(node))) attach(node, [known.get(node.decision)], true);
  return { lines, pending: candidates.filter((n) => !joined.has(sourceKey(n))), joined };
}
