import { businessMemory, type LocalEncoder } from './models/businessMemory.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';
import { projectAccess } from './meeting-project-access.js';
import { gradeLinks } from './meeting-business-links.js';
import { transcriptMentions } from '../../scripts/knowledge/meeting-project-recall.js';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

export async function businessMemoryStudy(
  input: LanguageInput,
  base: Record<'first' | 'back', Proposal[]>,
  encode: LocalEncoder,
  triggered?: ReadonlySet<string>,
) {
  const predict = await businessMemory(input, encode, triggered);
  const mentions = transcriptMentions(input);
  const grade = { ...input, roots: new Set<string>() };
  const kinds = ['project', 'client'] as const;
  function pass(first: boolean, rows: ReturnType<typeof predict>) {
    const baseline = { name: 'existing', rows: first ? base.first : base.back };
    const start = freezeStack(grade, [baseline], first);
    function evidence(kind: (typeof kinds)[number]) {
      const out = {
        single: 0,
        shortlist: 0,
        candidateHit: 0,
        ambiguous: 0,
        before: 0,
        after: 0,
        opposed: 0,
        changed: 0,
        corrected: 0,
        broken: 0,
        bothWrong: 0,
        priorOnly: 0,
        subsequentOnly: 0,
        neither: 0,
        stable: 0,
        grounded: 0,
      };
      for (const row of rows) {
        const { before, after, latest, paired, grounded, candidates } = row[kind];
        if (before) out.before++;
        if (after) out.after++;
        if (paired) out.stable++;
        if (grounded) out.grounded++;
        if (before && after && before !== after) out.opposed++;
        const refs = start.refs.filter((t) => t.kind === kind && t.meetingId === row.meeting);
        if (refs.length !== 1) continue;
        const id = refs[0].scopeId;
        out.single++;
        if (candidates.length) out.shortlist++;
        if (candidates.includes(id)) out.candidateHit++;
        if (candidates.length > 1) out.ambiguous++;
        if (!before) continue;
        if (latest && before !== latest) {
          out.changed++;
          if (before === id) out.corrected++;
          else if (latest === id) out.broken++;
          else out.bothWrong++;
        }
        if (after && before !== after) {
          if (before === id) out.priorOnly++;
          else if (after === id) out.subsequentOnly++;
          else out.neither++;
        }
      }
      return out;
    }
    function score(key: 'nearest' | 'before' | 'after' | 'latest' | 'paired' | 'grounded' | 'corroborated') {
      const proposals = rows.flatMap((r) =>
        kinds.flatMap((k) => (r[k][key] ? [{ meeting: r.meeting, scope: r[k][key]! }] : [])),
      );
      const trial = freezeStack(grade, [baseline, { name: key, rows: proposals }], first);
      const fresh = trial.score(trial.frozen[1].gain);
      const final = trial.score(trial.kept);
      return {
        covered: final.covered,
        project: fresh.project,
        client: fresh.client,
        verified: fresh.verified,
        risk: fresh.risk,
        unknown: fresh.unknown,
        allProject: final.project,
        allClient: final.client,
      };
    }
    const unseen = rows.flatMap((r) => {
      const actual = start.refs.filter((t) => t.kind === 'project' && t.meetingId === r.meeting);
      if (actual.length !== 1 || (first && !input.finished.has(r.meeting))) return [];
      const id = actual[0].scopeId,
        scope = start.active.get(id)!;
      if (mentions(r.meeting, scope)) return [];
      const available = !first || !!(scope.createdAt && scope.createdAt < start.docs.get(r.meeting)!.when);
      return [{ id, available, r }];
    });
    function compare(key: 'paired' | 'nearest' | 'latest' | 'before') {
      let hit = 0,
        conflict = 0,
        abstain = 0;
      for (const { id, r } of unseen) {
        const proposed = r.project[key];
        if (!proposed) abstain++;
        else if (proposed === id) hit++;
        else conflict++;
      }
      return { hit, conflict, abstain };
    }
    return {
      unnamed: {
        total: unseen.length,
        usable: unseen.filter((t) => t.r.usable).length,
        available: unseen.filter((t) => t.available).length,
        inMemory: unseen.filter((t) => t.r.project.candidates.includes(t.id)).length,
        nearest: compare('nearest'),
        paired: compare('paired'),
        latest: compare('latest'),
        before: compare('before'),
      },
      dated: rows.filter((r) => r.dated).length,
      usable: rows.filter((r) => r.usable).length,
      nearest: score('nearest'),
      baseline: start.score(start.kept),
      project: evidence('project'),
      client: evidence('client'),
      before: score('before'),
      after: score('after'),
      latest: score('latest'),
      bracketed: score('paired'),
      both: score('grounded'),
      corroborated: score('corroborated'),
    };
  }
  const frozen = predict(true, true, true, 'pool');
  const refreshed = predict(false, true, true, 'pool');
  function run(first: boolean, held = false) {
    const stage = predict(first, held);
    const body = held ? (first ? frozen : refreshed) : predict(first, held, true);
    return {
      stage: pass(first, stage),
      raw: pass(first, body),
      links: gradeLinks(input, stage, body, first),
    };
  }
  const first = run(true),
    back = run(false),
    heldFirst = run(true, true),
    heldBack = run(false, true);
  return {
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    access: projectAccess(input, base, frozen, refreshed),
    first: first.stage,
    back: back.stage,
    heldFirst: heldFirst.stage,
    heldBack: heldBack.stage,
    rawFirst: first.raw,
    rawBack: back.raw,
    rawHeldFirst: heldFirst.raw,
    rawHeldBack: heldBack.raw,
    links: { first: first.links, back: back.links, heldFirst: heldFirst.links, heldBack: heldBack.links },
  };
}
