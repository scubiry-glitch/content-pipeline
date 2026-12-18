import { createHash } from 'node:crypto';
import { kernel } from '../../src/modules/meeting-notes/scope/projectResidual.js';
import { normalizeQuoteText } from '../../src/modules/meeting-notes/runs/staged/stage4.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';

export type TopicSource = { topic: string; proof: unknown };
export type Topic = { text: string; at?: string };
export async function readTopicSources(db: SuggestDb, workspace: string, ids: string[]) {
  const result = new Map<string, TopicSource>();
  if (!workspace || !ids.length) return result;
  const { rows } = await db.query(
    `SELECT id,metadata->>'titleTopic' AS topic,metadata->'titleEvidence' AS proof
 FROM assets WHERE workspace_id=$1 AND id=ANY($2::text[]) AND is_deleted IS NOT TRUE
 AND is_hidden IS NOT TRUE AND metadata->>'archived' IS DISTINCT FROM 'true'
 AND confidentiality IN ('public','internal') AND metadata->>'titleSource'='summary'
 AND metadata->>'titleLocked' IS DISTINCT FROM 'true' AND metadata->>'manualTitle' IS DISTINCT FROM 'true'
 AND jsonb_typeof(metadata->'titleTopic')='string' AND position(metadata->>'titleTopic' in title)>0`,
    [workspace, ids],
  );
  for (const r of rows) if (r.topic?.trim()) result.set(r.id, { topic: r.topic, proof: r.proof });
  return result;
}

// Older bulk summaries have no creation clock. Restrict them to the current
// backfill comparison. Never fall back to that arm for a stale staged title.
export function topicAt(
  src: TopicSource | undefined,
  run: { runId?: string; at: string } | undefined,
  raw: string,
  turns: { n: number; text: string }[],
  first: boolean,
): Topic | undefined {
  if (!src || !turns.length || !src.topic.trim()) return;
  const { topic, proof } = src;
  if (proof == null) return first ? undefined : { text: topic };
  if (typeof proof !== 'object' || !run?.runId || !run.at) return;
  const p = proof as Record<string, unknown>;
  if (p.runId !== run.runId || p.sourceHash !== createHash('sha256').update(raw).digest('hex')) return;
  if (!Array.isArray(p.turns) || ![1, 2].includes(p.turns.length)) return;
  const lines = p.turns.map((n) => normalizeQuoteText(turns.find((t) => t.n === n)?.text ?? ''));
  const match = (s: string, i: number) => {
    const key = normalizeQuoteText(s);
    return key.length >= 3 && lines[i].includes(key);
  };
  // Stage titles concatenate one or two verbatim phrases. A phrase itself
  // may contain 与, so try each separator without stitching different turns.
  if (
    lines.length === 1
      ? match(topic, 0)
      : [...topic.matchAll(/与/g)].some(
          (m) => match(topic.slice(0, m.index), 0) && match(topic.slice(m.index! + 1), 1),
        )
  )
    return { text: topic, at: run.at };
}

type Prior = { project: string; time: number; score: number; index: number };
const counts = () => ({ hit: 0, different: 0, unknown: 0, veto: 0 });
type Grade = (counter: ReturnType<typeof counts>, project?: string) => void;

// Include everyone tied at the cutoff. Input order must not decide unanimity.
function agreed(rows: Prior[], n: number) {
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  const threshold = sorted[n - 1]?.score;
  if (!(threshold > 0)) return;
  const top = sorted.filter((r) => r.score >= threshold);
  return top.every((r) => r.project === top[0].project) ? top[0].project : undefined;
}

export function topicComparison(topics: (Topic | undefined)[], first: boolean) {
  const index = kernel(topics.map((t) => t?.text ?? ''));
  const scores = topics.map((t, i) => (t && index.populated(i) ? index.row(i) : undefined));
  return () => {
    const out = {
      eligible: 0,
      traced: 0,
      multiple: 0,
      single: counts(),
      speech: counts(),
      triple: counts(),
      speechTriple: counts(),
      tracedTriple: counts(),
      popular: counts(),
      sameSpeech: counts(),
      spread: counts(),
      projects: 0,
      largest: 0,
    };
    const distribution = new Map<string, number>();
    function check(i: number, when: string, ranked: Prior[], grade: Grade) {
      const row = scores[i];
      if (!row) return;
      out.eligible++;
      if (topics[i]?.at) out.traced++;
      const pool = ranked.filter(({ index: j }) => {
        const at = topics[j]?.at;
        return scores[j] && (!first || (at && at < when));
      });
      const frequency = new Map<string, number>();
      for (const { project } of pool) frequency.set(project, (frequency.get(project) ?? 0) + 1);
      if (frequency.size < 2) return;
      out.multiple++;
      const titles = pool.map((r) => ({ ...r, score: row[r.index] }));
      grade(out.single, agreed(titles, 1));
      grade(out.speech, agreed(pool, 1));
      grade(out.speechTriple, agreed(pool, 3));
      const traced = titles.filter((r) => topics[r.index]?.at);
      if (topics[i]?.at && new Set(traced.map((r) => r.project)).size >= 2)
        grade(out.tracedTriple, agreed(traced, 3));
      const p = agreed(titles, 3);
      if (!p) return;
      grade(out.triple, p);
      distribution.set(p, (distribution.get(p) ?? 0) + 1);
      out.projects = distribution.size;
      out.largest = Math.max(...distribution.values());
      const [a, b] = [...frequency].sort((x, y) => y[1] - x[1]);
      grade(out.popular, a[1] > b[1] ? a[0] : undefined);
      grade(out.sameSpeech, agreed(pool, 1));
      // Keep one source from each 24-hour binding window, testing the
      // strongest neighbours first. Ambiguous ordering is not a witness.
      const sorted = titles.filter((r) => r.score > 0).sort((x, y) => y.score - x.score);
      const distinct: Prior[] = [];
      for (const [k, s] of sorted.entries()) {
        if (distinct.some((t) => Math.abs(t.time - s.time) < 86_400_000_000)) continue;
        if (s.score === sorted[k + 1]?.score || s.score === sorted[k - 1]?.score || s.project !== p) break;
        distinct.push(s);
        if (distinct.length === 3) {
          grade(out.spread, p);
          break;
        }
      }
    }
    return { out, check };
  };
}

type TargetRow = {
  meeting: string;
  projects: { id: string; name: string }[];
  example?: {
    runId: string;
    at: string;
    when: string;
    speech: string;
    embedded: { object: string; quote: string }[];
    objects: ReadonlyMap<string, Set<string>>;
    targets: { name: string; entity: string; quote: string }[];
  };
};
type GradeInput = Parameters<typeof import('./meeting-stack.js').freezeStack>[0];
const selection = () => ({ ...counts(), competing: 0 });
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

// Measure how much direct project evidence is actually present. A goal,
// a fact object or their agreement is never a binding instruction.
export function projectTargets(
  workspace: string,
  rows: TargetRow[],
  topics: (Topic | undefined)[],
  first: boolean,
  evidence: import('./meeting-project-gaps.js').GapEvidence,
) {
  const delivery = first ? evidence.firstDelivery : evidence.backDelivery;
  const actions = first ? evidence.teams?.first : evidence.teams?.back;
  const plans = rows.flatMap(({ meeting, projects, example: d }, i) => {
    if (!d) return [];
    const goals = (evidence.agendas ?? [])
      .filter(
        (g) => g.meeting === meeting && g.runId === d.runId && g.title && g.at >= d.when && g.at <= d.at,
      )
      .map((g) => norm(g.title));
    const topic = topics[i];
    if (topic?.at === d.at) goals.push(norm(topic.text));
    const proofs = (delivery?.get(meeting)?.proofs ?? []).filter(
      (p) => p.workspace === workspace && p.meeting === meeting && p.at === d.at,
    );
    const points = (actions?.get(meeting) ?? []).filter((a) => a.at === d.at);
    const repeated = d.targets.some((a) =>
      rows.some((r) => {
        const b = r.example;
        if (r.meeting === meeting || !b || (first && b.at >= d.when)) return false;
        return b.targets.some(
          (t) =>
            t.name === a.name &&
            t.entity === a.entity &&
            !t.quote.includes(a.quote) &&
            !a.quote.includes(t.quote),
        );
      }),
    );
    const picks = projects.flatMap(({ id, name }) => {
      const n = norm(name);
      if (n.length < 2 || !d.speech.includes(n)) return [];
      const goal = goals.some((g) => g.includes(n));
      const object = d.objects.has(n);
      const embedded = d.embedded.some((f) => f.object !== n && f.object.includes(n) && f.quote.includes(n));
      const action = points.some((p) => p.quote.includes(n) && p.statement.includes(n));
      const delivered = proofs.some((p) => p.project && norm(p.project) === n && norm(p.quote).includes(n));
      if (!goal && !object && !embedded && !action && !delivered) return [];
      return [
        {
          id,
          goal,
          object,
          embedded,
          action,
          delivery: delivered,
          joint: [goal, object || embedded, action, delivered].filter(Boolean).length >= 2,
        },
      ];
    });
    return [
      {
        meeting,
        typed: d.targets.length > 0,
        repeated,
        commissioned: proofs.some((p) => p.commissioner || p.context),
        picks,
      },
    ];
  });
  return (covered: ReadonlyMap<string, unknown>, refs: GradeInput['refs'], deny: GradeInput['deny']) => {
    const out = {
      typed: 0,
      repeated: 0,
      commissioned: 0,
      any: 0,
      goal: selection(),
      object: selection(),
      embedded: selection(),
      action: selection(),
      delivery: selection(),
      joint: selection(),
    };
    for (const r of plans) {
      if (covered.has(r.meeting)) continue;
      if (r.typed) out.typed++;
      if (r.repeated) out.repeated++;
      if (r.commissioned) out.commissioned++;
      if (r.picks.length) out.any++;
      const truth = refs.filter((a) => a.meetingId === r.meeting && a.kind === 'project');
      for (const k of ['goal', 'object', 'embedded', 'action', 'delivery', 'joint'] as const) {
        const choices = r.picks.filter((p) => p[k]);
        if (!choices.length) continue;
        const id = choices[0].id;
        out[k][
          choices.length > 1
            ? 'competing'
            : deny.has(r.meeting + ':' + id)
              ? 'veto'
              : !truth.length
                ? 'unknown'
                : truth.some((t) => t.scopeId === id)
                  ? 'hit'
                  : 'different'
        ]++;
      }
    }
    return out;
  };
}
