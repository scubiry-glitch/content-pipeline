type Ref = { meetingId: string; scopeId: string; kind: string; confirmed: boolean };

// Evaluation only. Missing labels on another copy of a meeting are not negative votes.
export function referenceAudit(
  docs: { id: string; family?: string; nodes?: { kind: string }[] }[],
  refs: Ref[],
  deny: ReadonlySet<string>,
) {
  const summarize = (kind: string) => {
    const groups = new Map<string, Set<string>[]>();
    const stats = { records: 0, withOperator: 0, multiple: 0, disjoint: 0, partial: 0, excluded: 0 };
    for (const m of docs) {
      const key = m.family ?? m.id;
      const rows = refs.filter((t) => t.meetingId === m.id && t.kind === kind);
      const usable = rows.filter((t) => !deny.has(m.id + ':' + t.scopeId));
      stats.excluded += rows.length - usable.length;
      if (usable.length) stats.records++;
      if (usable.some((t) => t.confirmed)) stats.withOperator++;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(new Set(usable.map((t) => t.scopeId)));
    }
    for (const records of groups.values()) {
      const known = records.filter((t) => t.size);
      if (known.length && known.length < records.length) stats.partial++;
      if (known.length < 2) continue;
      stats.multiple++;
      if (![...known[0]].some((s) => known.every((t) => t.has(s)))) stats.disjoint++;
    }
    return stats;
  };
  const known = new Set(
    refs
      .filter((t) => ['project', 'client'].includes(t.kind) && !deny.has(t.meetingId + ':' + t.scopeId))
      .map((t) => t.meetingId),
  );
  const unreferenced = docs.filter((m) => !known.has(m.id));
  return {
    project: summarize('project'),
    client: summarize('client'),
    unreferenced: {
      records: unreferenced.length,
      required: Math.max(0, Math.ceil((docs.length * 95) / 100) - (docs.length - unreferenced.length)),
      actions: unreferenced.filter((m) =>
        m.nodes?.some((n) => n.kind === 'mn.decision' || n.kind === 'mn.commitment'),
      ).length,
    },
  };
}

type Link = { meeting: string; scope: string; role: 'provider' | 'recipient' };

export function deliveryChoices(links: Link[], providerOnly: boolean) {
  return links
    .filter((t) => !providerOnly || t.role === 'provider')
    .map(({ meeting, scope }) => ({ meeting, scope }));
}

export function deliveryAudit(links: Link[], refs: Ref[]) {
  const empty = () => ({
    matched: 0,
    different: 0,
    noReference: 0,
    matchedWithOperator: 0,
    differentWithOperator: 0,
  });
  const out = { provider: empty(), recipient: empty() };
  for (const link of links) {
    const known = refs.filter((r) => r.kind === 'client' && r.meetingId === link.meeting);
    const stats = out[link.role];
    if (!known.length) stats.noReference++;
    else if (known.some((t) => t.scopeId === link.scope)) stats.matched++;
    else stats.different++;
    const byOperator = known.filter((t) => t.confirmed);
    if (byOperator.length)
      stats[
        byOperator.some((t) => t.scopeId === link.scope) ? 'matchedWithOperator' : 'differentWithOperator'
      ]++;
  }
  return out;
}
