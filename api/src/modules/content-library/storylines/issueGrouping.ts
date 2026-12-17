// 只合并阅读单元，不推断等价事实、分组或主线成员。模型输入与内部提示不进入响应。
import { digest, type LineFact, type LineIssue } from './issues.js';

export interface IssueHint {
  project?: string;
  agendaId?: string;
  blocked?: boolean;
  links?: string[];
  vector?: number[];
}
export type IssueBasis = 'relation' | 'semantic' | 'agenda' | 'turn' | 'object';
type Match = { basis: IssueBasis; score: number; comparePeers?: boolean };
const idOf = (f: LineFact) => f.kind + ':' + f.id;

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
function terms(text: string) {
  const cleaned = text.normalize('NFKC').toLowerCase().slice(0, 500);
  const words = new Set(
    [...segmenter.segment(cleaned)].filter((w) => w.isWordLike && w.segment.length > 1).map((w) => w.segment),
  );
  const grams = new Set<string>();
  // 短语跨分词边界时，以连续字对补召回。标点两侧不得拼接。
  for (const token of cleaned.match(/[\p{L}\d]+/gu) ?? [])
    for (let i = 0; i < token.length - 1; i++) grams.add(token.slice(i, i + 2));
  return { words, grams, cleaned };
}
function similarity(a?: number[], b?: number[]) {
  if (!a?.length || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}
const pairKey = (a: string, b: string) => (a < b ? a + '\0' + b : b + '\0' + a);

export function matchIssues(raw: LineFact[], hints: ReadonlyMap<string, IssueHint>) {
  const features = new Map<string, ReturnType<typeof terms>>();
  const frequency = new Map<string, number>();
  for (const f of raw) {
    const key = idOf(f),
      h = hints.get(key);
    if (!h || h.blocked || f.blockedLink || features.has(key) || !f.meetingId) continue;
    const feature = terms(f.text);
    features.set(key, feature);
    for (const gram of feature.grams) frequency.set(gram, (frequency.get(gram) ?? 0) + 1);
  }
  function compare(a: LineFact, b: LineFact, review: boolean): Match | undefined {
    const x = idOf(a),
      y = idOf(b),
      l = features.get(x),
      r = features.get(y);
    if (!l || !r) return;
    const left = hints.get(x)!,
      right = hints.get(y)!;
    if ((left.project ?? a.project) !== (right.project ?? b.project)) return;
    if (
      left.links?.includes(y) ||
      right.links?.includes(x) ||
      (a.implements === b.id && b.kind === 'decision') ||
      (b.implements === a.id && a.kind === 'decision')
    )
      return { basis: 'relation', score: 2 };
    const same = a.meetingId === b.meetingId;
    if (same && left.agendaId && right.agendaId && left.agendaId !== right.agendaId) return;
    const agenda = !!(same && left.agendaId && left.agendaId === right.agendaId);
    const turn = !!(same && a.anchors?.some((t) => t > 0 && b.anchors?.includes(t)));
    const shared = [...l.grams].filter((g) => r.grams.has(g));
    const common = shared.filter((g) => frequency.get(g)! <= Math.max(3, features.size * 0.12)).length;
    if (!common) return;
    const ratio = shared.length / Math.max(1, Math.min(l.grams.size, r.grams.size));
    const words = [...l.words].filter((w) => r.words.has(w)).length;
    // 议程、发言位置、共同主体或相近向量均不能单独决定合并。
    const semantic = similarity(left.vector, right.vector);
    // 共同抬头（如“园区搬迁”）可能占了所有重合词。追问不同事项时需要抬头外的证据。
    if (a.kind === b.kind && !turn) {
      let prefix = 0;
      while (prefix < l.cleaned.length && l.cleaned[prefix] === r.cleaned[prefix]) prefix++;
      if (
        prefix >= 4 &&
        Math.min(l.cleaned.length, r.cleaned.length) - prefix >= 4 &&
        shared.every((g) => l.cleaned.slice(0, prefix).includes(g))
      )
        return;
    }
    const supported = common >= 2 && (words >= 2 || ratio >= 0.3);
    if ((agenda || turn) && supported && (!review || ratio >= 0.25 || semantic >= 0.75))
      return { basis: turn ? 'turn' : 'agenda', score: 1 + ratio * 0.5 + semantic * 0.25 };
    if ((semantic >= (review ? 0.88 : 0.82) && supported) || (semantic >= 0.93 && common >= 1 && !review))
      return { basis: 'semantic', score: semantic + ratio * 0.1 };
    if (!same && semantic >= (review ? 0.72 : 0.65) && words >= 2 && common >= 2)
      return { basis: 'semantic', score: semantic, comparePeers: true };
    if (common >= 4 && words >= 2 && ratio >= (review ? 0.65 : 0.48))
      return { basis: 'object', score: ratio };
  }

  // 只比较各自范围内的单元。完全连接阻止 A≈B、B≈C 产生 A≈C。
  function cluster(units: LineFact[][], review: boolean) {
    const keys = units.map((u) => u.map(idOf).sort()[0]);
    const matches = new Map<string, Match>();
    const edges: { i: number; j: number; score: number; key: string }[] = [];
    // 按低频字对倒排召回，并另外纳入已生效的关系，不在全库做笛卡尔积。
    const postings = new Map<string, Set<number>>();
    const nodes = new Map(units.flatMap((u, i) => u.map((f) => [idOf(f), i] as const)));
    const candidates = units.map(() => new Set<number>());
    const add = (i: number, j: number | undefined) => {
      if (j !== undefined && i !== j) candidates[Math.max(i, j)].add(Math.min(i, j));
    };
    for (const [i, unit] of units.entries())
      for (const f of unit) {
        const key = idOf(f),
          feature = features.get(key);
        if (!feature) continue;
        for (const link of hints.get(key)?.links ?? []) add(i, nodes.get(link));
        if (f.implements) add(i, nodes.get('decision:' + f.implements));
        for (const gram of feature.grams) {
          if (frequency.get(gram)! > Math.min(48, Math.max(3, features.size * 0.12))) continue;
          const others = postings.get(gram) ?? new Set<number>();
          for (const j of others) add(i, j);
          others.add(i);
          postings.set(gram, others);
        }
      }
    const scores = units.map(() => [] as number[]);
    for (const [i, set] of candidates.entries())
      for (const j of set) {
        let best: Match | undefined;
        for (const left of units[i])
          for (const right of units[j]) {
            const m = compare(left, right, review);
            if (m && (!best || m.score > best.score)) best = m;
          }
        if (best) {
          const key = pairKey(keys[i], keys[j]);
          matches.set(key, best);
          edges.push({ i, j, score: best.score, key });
          scores[i].push(best.score);
          scores[j].push(best.score);
        }
      }
    // 中等相似度要求双方互选，存在接近的第二解释时保留原状。
    const runnerUp = scores.map((s) => s.sort((a, b) => b - a)[1] ?? 0);
    for (const { i, j, key, score } of edges)
      if (matches.get(key)?.comparePeers && score - Math.max(runnerUp[i], runnerUp[j]) < 0.04)
        matches.delete(key);
    const groups = units.map((_, i) => [i]);
    for (const { i, j } of edges.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key))) {
      const a = groups[i],
        b = groups[j];
      if (a === b || !a.every((x) => b.every((y) => matches.has(pairKey(keys[x], keys[y]))))) continue;
      const g = [...a, ...b].sort((x, y) => x - y);
      for (const k of g) groups[k] = g;
    }
    return [...new Set(groups)].map((indices) => {
      const basis = new Set<IssueBasis>();
      for (const i of indices)
        for (const j of indices) if (i < j) basis.add(matches.get(pairKey(keys[i], keys[j]))!.basis);
      return { indices, basis: [...basis].sort() };
    });
  }
  return {
    boundary(f: LineFact) {
      const hint = hints.get(idOf(f));
      return hint?.blocked ? 'isolated:' + idOf(f) : (hint?.project ?? f.project);
    },
    group(issues: LineIssue[]) {
      const units = issues.map((i) => i.facts.flatMap((f) => f.sources));
      return cluster(units, false).map(({ indices, basis }) => {
        const members = indices.map((i) => issues[i]);
        const primary = members.find((i) => i.facts.some((f) => f.kind === 'decision')) ?? members[0];
        if (indices.length === 1) return primary;
        return { ...primary, basis, facts: members.flatMap((i) => i.facts) };
      });
    },
    review(unassigned: LineFact[]) {
      const sorted = [...unassigned].sort((a, b) => idOf(a).localeCompare(idOf(b)));
      return cluster(
        sorted.map((f) => [f]),
        true,
      )
        .flatMap(({ indices, basis }) => {
          if (indices.length < 2) return [];
          const sources = indices.map((i) => idOf(sorted[i]));
          const meetingCount = new Set(indices.map((i) => sorted[i].meetingId)).size;
          return [{ key: digest(sources), sources, meetingCount, basis }];
        })
        .sort(
          (a, b) =>
            b.meetingCount - a.meetingCount ||
            b.sources.length - a.sources.length ||
            a.key.localeCompare(b.key),
        );
    },
  };
}
export type IssueMatcher = ReturnType<typeof matchIssues>;
