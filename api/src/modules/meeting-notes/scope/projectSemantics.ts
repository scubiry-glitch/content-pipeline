// One batch uses one encoder revision. All times are fixed-width UTC strings.
export type SemanticMeeting = {
  workspace: string;
  id: string;
  when: string;
  fingerprint: string;
  parts: number[][];
};
export type SemanticExample = SemanticMeeting & { scopeId: string; boundAt?: string; automatic?: boolean };
function dot(a: number[], b: number[]) {
  let value = 0;
  for (let i = 0; i < a.length; i++) value += a[i] * b[i];
  return value;
}
function mean(parts: number[][]) {
  const result = Array<number>(parts[0].length).fill(0);
  for (const v of parts) for (let i = 0; i < v.length; i++) result[i] += v[i] / parts.length;
  return result;
}
function centered(v: number[], background: number[]) {
  const data = v.map((x, i) => x - background[i]);
  const scale = Math.sqrt(dot(data, data)) || 1;
  return data.map((x) => x / scale);
}

export type ProjectProfile = { id: string; workspace: string; vector: number[]; mentions: number };
export function semanticProject(
  target: SemanticMeeting,
  history: SemanticExample[],
  activeIds: string[],
  profiles: ProjectProfile[] = [],
) {
  const dim = target.parts[0]?.length;
  if (!dim || !target.when || !target.fingerprint || !target.workspace) return;
  const valid = (m: SemanticMeeting) =>
    m.parts.length > 0 && m.parts.every((p) => p.length === dim && Math.abs(dot(p, p) - 1) < 0.001);
  if (!valid(target)) return;
  const active = new Set(activeIds);
  const unique = new Map<string, SemanticExample>();
  const conflicts = new Set<string>();
  for (const h of history) {
    if (
      h.workspace !== target.workspace ||
      h.id === target.id ||
      h.automatic ||
      !h.boundAt ||
      h.boundAt >= target.when ||
      !h.when ||
      h.when >= target.when ||
      !h.fingerprint ||
      h.fingerprint === target.fingerprint ||
      !valid(h)
    )
      continue;
    const old = unique.get(h.fingerprint);
    if (old && old.scopeId !== h.scopeId) conflicts.add(h.fingerprint);
    if (!old || h.id < old.id) unique.set(h.fingerprint, h);
  }
  const inputs = [...unique.values()].filter((h) => !conflicts.has(h.fingerprint) && active.has(h.scopeId));
  const labels = profiles.filter(
    (p) =>
      p.workspace === target.workspace &&
      active.has(p.id) &&
      p.vector.length === dim &&
      Math.abs(dot(p.vector, p.vector) - 1) < 0.001,
  );
  if (!inputs.length && !labels.length) return;
  // Subtract each population's own mean: short project summaries and transcripts have different backgrounds.
  const zero = Array<number>(dim).fill(0);
  const background = inputs.length ? mean(inputs.flatMap((x) => x.parts)) : zero;
  const labelMean = labels.length > 1 ? mean(labels.map((p) => p.vector)) : zero;
  const query = centered(mean(target.parts), background);
  const groups = new Map<string, { id: string; score: number; vector: number[] }[]>();
  for (const h of inputs) {
    const vector = centered(mean(h.parts), background);
    if (!groups.has(h.scopeId)) groups.set(h.scopeId, []);
    groups.get(h.scopeId)!.push({ id: h.id, score: dot(query, vector), vector });
  }
  const ranked = [...active]
    .flatMap((scopeId) => {
      const rows = groups.get(scopeId) ?? [];
      const label = labels.find((p) => p.id === scopeId);
      if (!rows.length && !label) return [];
      rows.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      const nearest = rows.slice(0, 2);
      const vector = label ? centered(label.vector, labelMean) : zero;
      const similarity = (part: number[]) =>
        dot(part, vector) + 0.4 * Math.max(0, ...nearest.map((n) => dot(n.vector, part)));
      // A literal name can corroborate retrieval, never determine assignment alone.
      const mentions = label?.mentions ?? 0;
      const score = similarity(query) + Math.min(0.22, mentions * 0.05);
      return [{ scopeId, nearest, similarity, score, meaning: dot(query, vector), mentions }];
    })
    .sort((a, b) => b.score - a.score || a.scopeId.localeCompare(b.scopeId));
  const best = ranked[0];
  if (!best) return;
  const margin = best.score - (ranked[1]?.score ?? 0);
  const votes = target.parts
    .map((p) => centered(p, background))
    .filter((p) => ranked.slice(1).every((c) => best.similarity(p) > c.similarity(p))).length;
  const nearest = best.nearest[0]?.score ?? 0;
  const supported = best.nearest.length >= 2 && nearest >= 0.25 && best.nearest[1].score > 0.08;
  const corroborated = best.mentions >= 3 && (best.meaning >= 0.12 || nearest >= 0.2);
  const strong =
    ranked.length >= 2 &&
    target.parts.length >= 2 &&
    best.score >= 0.24 &&
    margin >= 0.05 &&
    ((supported && votes * 3 >= target.parts.length * 2) || (corroborated && votes * 3 >= target.parts.length));
  return {
    action: strong ? ('bind' as const) : ('review' as const),
    scopeId: best.scopeId,
    sources: best.nearest.map((n) => n.id),
    score: best.score,
    margin,
    votes,
    parts: target.parts.length,
    meaning: best.meaning,
    nearest,
  };
}
