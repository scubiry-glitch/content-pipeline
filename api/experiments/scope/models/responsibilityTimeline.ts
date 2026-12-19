export type ResponsibilityChange = {
  workspace: string;
  meeting: string;
  from: string;
  to?: string;
  kind: 'handover_from' | 'completes' | 'cancels';
  item?: string;
  effective?: string;
  recorded: string;
};
type Query = {
  workspace: string;
  meeting: string;
  key: string;
  item?: string;
  day: string;
  cutoff?: string;
};
const validDay = (s?: string): s is string =>
  !!s &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
// Keep microseconds. Millisecond rounding would admit later writes at the first cutoff.
function instant(s: string) {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?Z$/.exec(s);
  if (m && validDay(s.slice(0, 10)) && Number.isFinite(Date.parse(s)))
    return m[1] + '.' + (m[2] ?? '').padEnd(6, '0');
}

// Follow the responsibility for one explicitly identified item. A change of
// assignee yields another node to inspect, never a project or meeting label.
export function responsibilityAt(q: Query, changes: readonly ResponsibilityChange[]) {
  const limit = q.cutoff === undefined ? undefined : instant(q.cutoff);
  if (!q.workspace || !q.meeting || !q.key || !validDay(q.day) || (q.cutoff !== undefined && !limit)) return;
  let key = q.key,
    previous = '';
  const via: string[] = [],
    seen = new Set<string>();
  while (!seen.has(key)) {
    seen.add(key);
    const next = new Map<string, ResponsibilityChange>();
    for (const c of changes) {
      if (c.workspace !== q.workspace || c.from !== key) continue;
      const at = instant(c.recorded);
      if (!at) return;
      if (limit && at > limit) continue;
      if (!c.meeting || !validDay(c.effective)) return;
      if (c.effective > q.day) continue;
      if (c.kind === 'completes' && c.meeting === q.meeting && c.effective === q.day) continue;
      if (c.kind !== 'handover_from' || !q.item || !c.item || !c.to) return;
      if (c.item !== q.item) continue;
      if (c.effective <= previous) return;
      next.set(JSON.stringify([c.meeting, c.to, c.effective]), c);
    }
    if (!next.size) return { key, via };
    if (next.size !== 1) return;
    const [edge] = next.values();
    via.push(edge.meeting);
    previous = edge.effective!;
    key = edge.to!;
  }
}
