import { createHash } from 'node:crypto';
import { assembleEvidence } from '../review/actionEvidence.js';
import { projectMemory, type Frame } from './projection.js';
import { makeTrial, type Material } from './understanding.js';

const stable = (id: string) =>
  createHash('sha256')
    .update('ADR-008-G12-v1/' + id)
    .digest('hex');
export type Question = NonNullable<ReturnType<typeof buildQuestion>>;

// Retrieve once, then use exactly the same candidates for the two history arms.
// The evaluator can keep the local mapping, but only trial[arm] may enter a model request.
export function buildQuestion(now: Frame, prior: Frame[], redact: (s: string) => string = (s) => s) {
  const history = prior
    .filter(
      (f) =>
        f.ws === now.ws && f.at < now.at && f.known <= now.known && f.group !== now.group && f.id !== now.id,
    )
    .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    .slice(0, 119);
  const lookup = new Map(history.map((f) => [f.id, f]));
  const blind = { ...now, projects: [], entities: [], events: [], actions: [], people: [] };
  const pool = projectMemory(blind, history).items;
  const lead = pool[0];
  if (!lead) return;
  const turns = new Set(lead.current.map((l) => l.turn));
  const related = pool.filter((c) => c.current.some((l) => turns.has(l.turn)));
  const chosen = [...related, ...pool.filter((c) => !related.includes(c))]
    .slice(0, 3)
    .sort((a, b) => stable(a.id).localeCompare(stable(b.id)));
  const options: Material['options'] = [];
  const projects: string[] = [],
    ids: string[] = [];
  for (const c of chosen) {
    const frame = lookup.get(c.sourceId);
    const action = frame?.actions.find((a) => a.id === c.id);
    if (!frame || !action) continue;
    const focus = assembleEvidence(frame.turns, action.anchors, action.refs).focus;
    if (!focus) continue;
    const source = redact(focus.quote);
    if (source.trim().length < 4) continue;
    const project = frame.projects[0];
    if (project && !projects.includes(project)) projects.push(project);
    const raw = [
      ...c.history
        .slice()
        .reverse()
        .map((h) => lookup.get(h.meetingId)?.turns[h.turn - 1]?.text ?? ''),
      ...frame.turns.slice(focus.turn, focus.turn + 2).map((t) => t.text),
      ...frame.turns.slice(Math.max(0, focus.turn - 2), focus.turn - 1).map((t) => t.text),
    ]
      .filter(Boolean)
      .map(redact);
    options.push({
      project: project ? 'S' + (projects.indexOf(project) + 1) : null,
      source,
      raw,
      action: redact(c.action),
      decision: c.decision ? redact(c.decision) : undefined,
      reports: c.history.map((h) => redact(h.quote)),
    });
    ids.push(c.id);
  }
  if (!options.length) return;
  const current = lead.current.map((line) => redact(line.text));
  if (!current.some((s) => s.trim().length >= 4)) return;
  return { meetingId: now.id, ids, projects, trial: makeTrial({ current, options }) };
}

export function sampleQuestions(
  frames: Frame[],
  ws: string,
  exclude: Set<string>,
  redact?: (s: string) => string,
) {
  const visible = frames.filter((f) => f.ws === ws);
  const groups = new Set<string>(),
    keys = new Set<string>();
  const out: Question[] = [];
  for (const target of [...visible].sort((a, b) => stable(a.id).localeCompare(stable(b.id)))) {
    if (
      exclude.has(target.id) ||
      groups.has(target.group) ||
      visible.some((f) => f.group === target.group && exclude.has(f.id))
    )
      continue;
    const q = buildQuestion({ ...target, known: Infinity }, visible, redact);
    if (!q || q.ids.length < 2 || keys.has(q.trial.key)) continue;
    groups.add(target.group);
    keys.add(q.trial.key);
    out.push(q);
    if (out.length === 12) break;
  }
  return out;
}

// Scope reachability diagnoses retrieval only. Ranking is computed before reading the held-out binding.
export function projectReach(
  frames: Frame[],
  ws: string,
  manual: Map<string, string>,
  snapshot?: (at: number) => Frame[],
  mode: 'memory' | 'continuous' = 'memory',
) {
  const visible = frames.filter((f) => f.ws === ws);
  const s = {
    manual: 0,
    unlabelled: 0,
    unavailable: 0,
    noPrior: 0,
    priorManual: 0,
    priorWithAction: 0,
    reachable: 0,
    taskTop3: 0,
    taskTop8: 0,
    projectTop3: 0,
    first: 0,
    withProject: 0,
  };
  for (const f of visible) {
    if (!manual.has(f.id)) {
      s.unlabelled++;
      continue;
    }
    s.manual++;
    const available = snapshot ? snapshot(f.known).filter((h) => h.ws === ws) : visible;
    if (!available.some((h) => h.id === f.id)) {
      s.unavailable++;
      continue;
    }
    const past = available
      .filter((h) => h.id !== f.id && h.group !== f.group && h.at < f.at && h.at >= f.at - 180 * 86400000)
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
      .slice(0, 119);
    const lookup = new Map(past.map((h) => [h.id, h.projects[0]]));
    const now = {
      ...f,
      known: snapshot ? f.known : Infinity,
      projects: [],
      actions: [],
      events: [],
      entities: [],
      people: [],
    };
    const result = projectMemory(now, past, Number.MAX_SAFE_INTEGER, mode);
    const items = result.items;
    const tasks = items.map((c) => lookup.get(c.sourceId));
    const projects = result.projects?.map((p) => p.id) ?? [...new Set(tasks.filter(Boolean))];
    const ref = manual.get(f.id)!;
    const previous = past.filter((h) => h.projects.includes(ref));
    if (!previous.length) s.noPrior++;
    if (previous.some((h) => manual.has(h.id))) s.priorManual++;
    if (previous.some((h) => h.actions.length)) s.priorWithAction++;
    if (projects.length) s.withProject++;
    if (tasks.includes(ref)) s.reachable++;
    if (tasks.slice(0, 3).includes(ref)) s.taskTop3++;
    if (tasks.slice(0, 8).includes(ref)) s.taskTop8++;
    if (projects.slice(0, 3).includes(ref)) s.projectTop3++;
    if (projects[0] === ref) s.first++;
  }
  return s;
}
