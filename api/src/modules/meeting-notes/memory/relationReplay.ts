import { createHash } from 'node:crypto';
import type { DatabaseAdapter } from '../types.js';
import { assembleEvidence } from '../review/actionEvidence.js';
import { locateReport } from './continuity.js';
import { readFrames } from './read.js';
import { projectMemory, type Frame, type Candidate } from './projection.js';
import type { Reader } from './relationJudgment.js';
import {
  checkSelections,
  matchInput,
  comparePrompt,
  selectPrompt,
  selectedEvidence,
  selectionInput,
  splitEvidence,
} from './selectedFacts.js';
import type { Packet } from './understanding.js';

// Diagnostic projection only. Never join separate speakers or change a published turn.
export function restoreSplit(m: Frame): Frame {
  const actions = m.actions.map((a) => {
    if (
      !Array.isArray(a.refs) ||
      a.refs.length !== 1 ||
      a.anchors?.length !== 2 ||
      assembleEvidence(m.turns, a.anchors, a.refs).issue !== 'unlocated'
    )
      return a;
    const [lo, hi] = [...a.anchors].sort((x, y) => x - y);
    const l = m.turns[lo - 1],
      r = m.turns[hi - 1],
      ref = a.refs[0],
      q = ref?.quote;
    if (
      hi !== lo + 1 ||
      !l ||
      !r ||
      l.speaker !== r.speaker ||
      l.speechSpans?.length ||
      r.speechSpans?.length ||
      ref?.source ||
      !a.anchors.includes(ref?.turn) ||
      typeof q !== 'string' ||
      q.length < 8 ||
      q.length > 200
    )
      return a;
    const all = m.turns.map((t) => t.text).join('');
    if (all.indexOf(q) < 0 || all.indexOf(q) !== all.lastIndexOf(q)) return a;
    const cuts = Array.from({ length: q.length - 7 }, (_, i) => i + 4).filter(
      (i) => l.text.endsWith(q.slice(0, i)) && r.text.startsWith(q.slice(i)),
    );
    if (cuts.length !== 1) return a;
    const refs = [
      { turn: lo, quote: q.slice(0, cuts[0]) },
      { turn: hi, quote: q.slice(cuts[0]) },
    ];
    return assembleEvidence(m.turns, a.anchors, refs).issue ? a : { ...a, refs };
  });
  return { ...m, actions };
}

// Return original text, without reading the meeting's relation outcomes.
export function stageWindows(m: Frame) {
  const marked = new Set(
    m.actions.flatMap((a) => assembleEvidence(m.turns, a.anchors, a.refs).focus?.turn ?? []),
  );
  return splitEvidence(m.turns.map((t) => t.text)).map((s) => ({
    turn: s.line,
    text: s.quote,
    marked: marked.has(s.line),
  }));
}
function past(visible: Frame[], target: Frame) {
  return visible
    .filter((f) => f.ws === target.ws && f.at < target.at)
    .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    .slice(0, 119);
}
function freeze(f: Frame, strict = false): Frame {
  return {
    ...f,
    events: [],
    links: [],
    known: strict ? f.known : Infinity,
    ...(strict ? { actions: [], people: [], projects: [], entities: [] } : {}),
  };
}
const stats = () => ({ items: 0, hits: 0, paired: 0, missingQuote: 0, otherPassage: 0 });
export function diagnoseRelations(frames: Frame[], ws: string, snapshot?: (at: number) => Frame[]) {
  const visible = frames.filter((m) => m.ws === ws);
  const restored = visible.map(restoreSplit);
  const x = {
    meetings: visible.length,
    unavailable: 0,
    refs: 0,
    human: 0,
    repaired: snapshot
      ? null
      : restored.reduce((n, m, i) => n + m.actions.filter((a, j) => a !== visible[i].actions[j]).length, 0),
    conflicts: 0,
    originMissing: 0,
    passages: 0,
    anchored: 0,
    verifiable: 0,
    stageTurn: 0,
    fullSentence: 0,
    added: 0,
    lost: 0,
    before: stats(),
    after: stats(),
  };
  for (const f of visible) {
    const available = snapshot ? snapshot(f.known).filter((m) => m.ws === ws) : visible;
    const target = available.find((m) => m.id === f.id);
    if (!target) {
      x.unavailable++;
      continue;
    }
    const now = freeze(target, !!snapshot);
    const prior = past(available, now);
    const before = projectMemory(now, prior, 8, 'continuous').items;
    const after = projectMemory(
      now,
      snapshot ? prior.map(restoreSplit) : past(restored, now),
      8,
      'continuous',
    ).items;
    const sentences = stageWindows(now);
    x.passages += sentences.length;
    x.anchored += sentences.filter((s) => s.marked).length;
    // Reveal references only after both candidate lists and passage boundaries are frozen.
    for (const e of f.events.filter((e) => e.status === 'active')) {
      x.refs++;
      if (e.human) x.human++;
      const src = prior.find((m) => m.actions.some((a) => a.id === e.id));
      if (!src) x.originMissing++;
      else if (src.projects.length && now.projects.length && !src.projects.includes(now.projects[0]))
        x.conflicts++;
      const cite = locateReport(now, e.refs);
      if (cite) {
        x.verifiable++;
        if (sentences.some((s) => s.turn === cite.turn && s.marked)) x.stageTurn++;
        if (sentences.some((s) => s.turn === cite.turn && s.text.includes(cite.quote))) x.fullSentence++;
      }
      const has = (list: Candidate[]) => list.find((c) => c.id === e.id);
      if (!has(before) && has(after)) x.added++;
      if (has(before) && !has(after)) x.lost++;
      for (const [v, items] of [
        [x.before, before],
        [x.after, after],
      ] as const) {
        const item = has(items);
        if (!item) continue;
        v.hits++;
        if (!cite) v.missingQuote++;
        else if (item.current.some((l) => l.turn === cite.turn && l.text.includes(cite.quote))) v.paired++;
        else v.otherPassage++;
      }
    }
    x.before.items += before.length;
    x.after.items += after.length;
  }
  return x;
}

const stable = (id: string) =>
  createHash('sha256')
    .update('G14/' + id)
    .digest('hex');
type Sheet = { meetingId: string; ids: string[]; packet: Packet };
// Local-only review material. Remove diagnostic tasks and meeting copies; split by time,
// then reserve each source for a single question. No edge labels or ranks in packets.
export function holdout(frames: Frame[], ws: string) {
  const visible = frames.filter((m) => m.ws === ws).map(restoreSplit);
  const reserved = new Set(visible.flatMap((m) => m.events.map((e) => e.id)));
  const links = visible.flatMap((m) => m.links ?? []).filter((l) => l.kind === 'same_as');
  const owners = new Map(visible.flatMap((m) => m.actions.map((a) => [a.id, m.group] as const)));
  const copies = new Set(
    visible.filter((m) => visible.some((t) => m !== t && t.group === m.group)).map((m) => m.group),
  );
  function reserve(ids: string[]) {
    for (const id of ids) reserved.add(id);
    let size = -1;
    while (reserved.size !== size) {
      size = reserved.size;
      for (const l of links)
        if (reserved.has(l.from) || reserved.has(l.to)) {
          reserved.add(l.from);
          reserved.add(l.to);
        }
      const blocked = new Set([...reserved].map((id) => owners.get(id)).filter((g) => g && copies.has(g)));
      for (const [id, g] of owners) if (blocked.has(g)) reserved.add(id);
    }
  }
  reserve([]);
  const boundary = visible.map((f) => f.at).sort((a, b) => a - b)[Math.floor((visible.length * 2) / 3)];
  const groups = new Set(visible.filter((m) => m.events.length).map((m) => m.group));
  const out: Sheet[] = [];
  for (const f of [...visible].sort((a, b) => b.at - a.at || stable(a.id).localeCompare(stable(b.id)))) {
    if (groups.has(f.group) || f.at < boundary) continue;
    const prior = past(visible, f).filter((t) => t.at < boundary);
    const pool = projectMemory(freeze(f), prior, 8, 'continuous').items.filter(
      (c) => !reserved.has(c.id) && !c.decisionReplaced,
    );
    const lead = pool[0];
    if (!lead) continue;
    const ids: string[] = [],
      options: Packet['options'] = [];
    for (const c of pool.slice(0, 3).sort((a, b) => stable(a.id).localeCompare(stable(b.id)))) {
      const m = prior.find((t) => t.id === c.sourceId),
        a = m?.actions.find((i) => i.id === c.id);
      if (!m || !a) continue;
      const source = assembleEvidence(m.turns, a.anchors, a.refs).focus?.quote;
      if (!source || source.length < 4) continue;
      ids.push(a.id);
      options.push({
        source,
        project: null,
        detail: [c.action, c.decision, ...c.history.map((h) => h.quote)]
          .filter(Boolean)
          .join(' ｜ ')
          .slice(0, 180),
      });
    }
    if (options.length < 2) continue;
    reserve(ids);
    groups.add(f.group);
    out.push({ meetingId: f.id, ids, packet: { current: lead.current.map((l) => l.text), options } });
    if (out.length === 12) break;
  }
  return out;
}
export async function auditRelations(db: DatabaseAdapter, ws: string) {
  const input = await readFrames(db, ws, null);
  if (!input) throw Error('Missing snapshot');
  const frames = input.snapshot(),
    sheets = holdout(frames, ws);
  return {
    truncated: input.truncated,
    chronological: diagnoseRelations(frames, ws),
    observed: diagnoseRelations(frames, ws, input.snapshot),
    holdout: { questions: sheets.length, tasks: sheets.reduce((n, s) => n + s.ids.length, 0) },
  };
}

// Offline full-text probe. Bound each call independently; a malformed chunk is counted, never retried.
export async function scanMeeting(target: Frame, frames: Frame[], ask: Reader) {
  const now = freeze(target);
  const prior = past(frames, now).map(restoreSplit);
  const ranked = projectMemory(now, prior, 8, 'continuous')
    .items.filter((c) => !c.decisionReplaced)
    .sort((a, b) => stable(a.id).localeCompare(stable(b.id)));
  const choices = ranked.flatMap((c) => {
    const old = prior.find((m) => m.id === c.sourceId),
      action = old?.actions.find((a) => a.id === c.id);
    if (!old || !action) return [];
    const src = assembleEvidence(old.turns, action.anchors, action.refs).focus?.quote;
    return src && src.length >= 4
      ? [
          {
            id: c.id,
            option: {
              source: src,
              project: null,
              detail: [c.action, c.decision, ...c.history.map((r) => r.quote)]
                .filter(Boolean)
                .join(' ｜ ')
                .slice(0, 180),
            },
          },
        ]
      : [];
  });
  const options = choices.map((o) => o.option);
  const windows = stageWindows(now);
  const selected: { turn: number; text: string }[] = [],
    answers: { turn: number; text: string; id: string }[] = [];
  let calls = 0,
    invalid = 0;
  for (let offset = 0; offset < windows.length; ) {
    let end = offset + 1,
      chars = windows[offset].text.length;
    while (end < windows.length && end - offset < 48 && chars + windows[end].text.length <= 3000)
      chars += windows[end++].text.length;
    const chunk = windows.slice(offset, end);
    offset = end;
    const lines = chunk.map((w) => w.text);
    const facts = selectedEvidence(lines, await ask(selectPrompt, selectionInput(lines)));
    calls++;
    if (!facts) {
      invalid++;
      continue;
    }
    for (const fact of facts) selected.push(chunk[fact.line - 1]);
    if (!facts.length || !choices.length) continue;
    const rows = checkSelections(facts, options, await ask(comparePrompt, matchInput(facts, options)));
    calls++;
    if (!rows) {
      invalid++;
      continue;
    }
    for (const row of rows)
      if (row.target) answers.push({ ...chunk[row.line - 1], id: choices[row.target - 1].id });
  }
  const refs = target.events.filter((e) => e.status === 'active');
  let verifiable = 0,
    candidates = 0,
    located = 0,
    paired = 0;
  for (const ref of refs) {
    if (choices.some((o) => o.id === ref.id)) candidates++;
    const cite = locateReport(target, ref.refs);
    if (!cite) continue;
    verifiable++;
    const covers = (s: { turn: number; text: string }) => s.turn === cite.turn && s.text.includes(cite.quote);
    if (selected.some(covers)) located++;
    if (answers.some((r) => r.id === ref.id && covers(r))) paired++;
  }
  return {
    sentences: windows.length,
    calls,
    invalid,
    selected: selected.length,
    proposals: answers.length,
    refs: refs.length,
    verifiable,
    candidates,
    located,
    paired,
  };
}
