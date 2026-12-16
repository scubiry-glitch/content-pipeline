import { emergingNames } from '../../src/modules/meeting-notes/scope/emergingNames.js';
import { availableSubjects } from '../../src/modules/meeting-notes/scope/maskedSubjects.js';
import type { Sample } from '../../src/modules/meeting-notes/scope/stageParticipation.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

type Trial = Sample & Pick<Parameters<typeof freezeStack>[0], 'refs'>;
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const compact = (s: string) => norm(s).replace(/\s+/g, '');

export async function emergingStudy(input: Trial, base: Record<'first' | 'back', Proposal[]>) {
  const predictions = emergingNames(input);
  const available = { first: new Set<string>(), back: new Set<string>() };
  await availableSubjects(input, (id, first, cs) => {
    if (cs.some((x) => !x.item.scope || !input.deny.has(id + ':' + x.item.scope)))
      available[first ? 'first' : 'back'].add(id);
  });
  function pass(k: 'first' | 'back') {
    const first = k === 'first',
      grade = { ...input, roots: new Set<string>() };
    const catalog = input.catalog.filter((s) => s.workspace === input.workspace);
    const baseline = { name: 'baseline', rows: base[k] };
    const frozen = freezeStack({ ...grade, refs: [] }, [baseline], first);
    const rows = predictions[k].filter((r) => !frozen.kept.has(r.meeting));
    const named = (id: string) => {
      const at = frozen.docs.get(id)!.when;
      return catalog.filter((s) => !first || !!(s.createdAt && s.createdAt < at));
    };
    const suggestions: Proposal[] = [];
    for (const { meeting, proven } of rows) {
      const known = named(meeting);
      for (const p of proven) {
        const matches = known.filter(
          (s) => norm(s.name) === p.name || s.aliases?.some((a) => norm(a) === p.name),
        );
        const s = matches[0];
        if (matches.length !== 1 || s.kind !== p.kind || s.status !== 'active' || norm(s.name) !== p.name)
          continue;
        if (s.entityId && s.entityId !== p.entity) continue;
        if (input.reservations.some((r) => norm(r.name) === p.name && r.owner !== s.id)) continue;
        if (known.some((other) => other.id !== s.id && norm(other.name).includes(p.name))) continue;
        suggestions.push({ meeting, scope: s.id });
      }
    }
    // Future names and membership labels appear only after all proposals have been frozen.
    const scored = freezeStack(grade, [baseline, { name: 'proven', rows: suggestions }], first);
    const active = catalog.filter((s) => s.status === 'active');
    const truth = (id: string) =>
      active.filter((s) => scored.refs.some((r) => r.meetingId === id && r.scopeId === s.id));
    const gaps = {
      empty: 0,
      emptyCatalog: 0,
      unavailable: 0,
      known: 0,
      noReference: 0,
      mentioned: 0,
      mentionedKnown: 0,
      mentionedLate: 0,
      knownSilent: 0,
      lateSilent: 0,
    };
    const blank = rows.filter((r) => !available[k].has(r.meeting));
    for (const { meeting } of blank) {
      const text = compact(
        input.docs
          .find((d) => d.workspace === input.workspace && d.id === meeting)!
          .text.replace(/<!--[\s\S]*?(?:-->|$)/g, ' '),
      );
      const visible = named(meeting).filter(
        (s) => s.status === 'active' && !input.deny.has(meeting + ':' + s.id),
      );
      const actual = truth(meeting),
        known = actual.filter((s) => visible.includes(s));
      const mentions = (s: (typeof active)[number]) => !!compact(s.name) && text.includes(compact(s.name));
      gaps.empty++;
      if (!visible.length) gaps.emptyCatalog++;
      if (!actual.length) gaps.noReference++;
      else if (!known.length) gaps.unavailable++;
      else gaps.known++;
      if (actual.some(mentions)) {
        gaps.mentioned++;
        if (known.some(mentions)) gaps.mentionedKnown++;
        else gaps.mentionedLate++;
      } else if (actual.length) {
        if (known.length) gaps.knownSilent++;
        else gaps.lateSilent++;
      }
    }
    function evaluate(
      method: 'raw' | 'shared' | 'typed' | 'proven' | 'combined' | 'union',
      onlyBlank: boolean,
    ) {
      const stats = {
        proposed: 0,
        matchedName: 0,
        recognizedLater: 0,
        laterHit: 0,
        hit: 0,
        top: 0,
        conflictOnly: 0,
        unknown: 0,
        noName: 0,
      };
      for (const r of onlyBlank ? blank : rows) {
        const choices = method === 'union' ? [...r.typed, ...r.shared] : r[method];
        if (!choices.length) continue;
        stats.proposed++;
        const visible = named(r.meeting);
        const refs = truth(r.meeting);
        const matches = choices.map((c) => {
          const found = active.filter((s) =>
            typeof c === 'string' ? norm(s.name) === c : norm(s.name) === c.name && s.kind === c.kind,
          );
          return found.length === 1 && !input.deny.has(r.meeting + ':' + found[0].id) ? found[0] : undefined;
        });
        const known = matches.flatMap((x) => (x ? [x] : []));
        if (!known.length) {
          stats.noName++;
          continue;
        }
        stats.matchedName++;
        if (known.some((x) => first && x.createdAt && !visible.includes(x))) stats.recognizedLater++;
        if (known.some((x) => refs.includes(x))) {
          stats.hit++;
          if (matches[0] && refs.includes(matches[0])) stats.top++;
          if (known.some((x) => refs.includes(x) && first && x.createdAt && !visible.includes(x)))
            stats.laterHit++;
        } else if (known.every((x) => refs.some((y) => x.kind === y.kind))) stats.conflictOnly++;
        else stats.unknown++;
      }
      return stats;
    }
    const measures = (onlyBlank: boolean) => ({
      raw: evaluate('raw', onlyBlank),
      shared: evaluate('shared', onlyBlank),
      typed: evaluate('typed', onlyBlank),
      proven: evaluate('proven', onlyBlank),
      combined: evaluate('combined', onlyBlank),
      union: evaluate('union', onlyBlank),
    });
    return {
      baseline: frozen.kept.size,
      gaps,
      ...measures(false),
      blank: measures(true),
      gain: scored.score(scored.frozen[1].gain),
      total: scored.score(scored.kept),
    };
  }
  return {
    n: input.docs.filter((d) => d.workspace === input.workspace).length,
    first: pass('first'),
    back: pass('back'),
  };
}
