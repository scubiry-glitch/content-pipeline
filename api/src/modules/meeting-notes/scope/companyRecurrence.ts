import { buildStage0 } from '../runs/staged/stage0.js';
import { activityLocator, visibleActivityTurns } from './activityTurns.js';
import type { CompanyEvidence } from './companyEvidence.js';
import { tokenized } from './projectAgenda.js';
import { generic } from './scopeEvidence.js';

const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const compact = (s: string) => norm(s).replace(/[\p{P}\p{S}\s]/gu, '');

// Keep Stage's original turn numbers. Comments may span several paragraphs.
// Neither a hidden fragment nor a quote stitched across a comment is a witness.
export function companyTurns(text: string, veto: RegExp) {
  const comments = /<!--[\s\S]*?(?:-->|$)/g;
  const hidden = (text.match(comments) ?? []).map(compact);
  const visible = text.split(comments).map(compact);
  const allowed = (s: string) =>
    !hidden.length || (!hidden.some((h) => h.includes(s)) && visible.some((v) => v.includes(s)));
  const locate = activityLocator(text);
  const turns = visibleActivityTurns(text, buildStage0({ content: text }).turns);
  return (name: string, quote: string, points: number[], statements: string[]) => {
    const hit = locate(quote, points);
    if (
      !hit ||
      veto.test(hit.context) ||
      generic.test(name) ||
      !allowed(compact(quote)) ||
      !tokenized(norm(quote)).has(name)
    )
      return;
    const first = statements.find((s) => s.includes(compact(quote)) || compact(quote).includes(s));
    if (!first || !allowed(first) || !compact(hit.context).includes(compact(quote))) return;
    const corroboration = new Set<string>();
    for (const t of turns) {
      if (t.n === hit.turn) continue;
      for (const part of norm(t.text).split(/[。!?;\n]/)) {
        if (!part.includes(name) || !tokenized(part).has(name)) continue;
        const s = compact(part);
        if (!statements.includes(s) || !allowed(s) || first.includes(s) || s.includes(first)) continue;
        corroboration.add(s);
      }
    }
    return { first, other: [...corroboration] };
  };
}

// Every participant supplies original evidence. There is no recursive expansion
// from a previously accepted member or from an existing directory label.
export function independentCompanies(
  sources: CompanyEvidence[],
  families: ReadonlyMap<string, string>,
  compatible: (a: CompanyEvidence, b: CompanyEvidence) => boolean,
) {
  const separate = (a: CompanyEvidence, b: CompanyEvidence) => {
    if (
      !a.recurring ||
      !b.recurring ||
      a.recurring.key === b.recurring.key ||
      !families.has(a.meeting) ||
      !families.has(b.meeting) ||
      families.get(a.meeting) === families.get(b.meeting) ||
      !compatible(a, b)
    )
      return false;
    const copied = (s: string, rows: string[]) => rows.some((t) => s.includes(t) || t.includes(s));
    return !copied(a.recurring.first, b.statements) && !copied(b.recurring.first, a.statements);
  };
  const accepted = new Set<CompanyEvidence>();
  for (const a of sources) {
    if (accepted.has(a)) continue;
    const peers = sources.filter((b) => separate(a, b));
    for (const [i, b] of peers.entries()) {
      const c = peers.slice(i + 1).find((other) => {
        if (!separate(b, other)) return false;
        const triple = [a, b, other];
        return triple.every((f) =>
          f.recurring!.other.some((s) => triple.every((x) => x === f || !x.statements.includes(s))),
        );
      });
      if (c) {
        accepted.add(a).add(b).add(c);
        break;
      }
    }
  }
  return accepted;
}
