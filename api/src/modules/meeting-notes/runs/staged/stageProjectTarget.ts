import type { Stage0Result } from './stage0.js';
import type { S3Ref } from './stage3.js';

// The ref is local to one Stage 0 registry. Never put the issuer's ID on
// the project, even when both parties occur in the same decision.
export function referencedParty(stage: Stage0Result, party: S3Ref, project: boolean) {
  const { name, refId } = party;
  if (!refId) return null;
  const entries = stage.entities.filter((e) => e.ref === refId);
  const [entry] = entries;
  if (
    !refId.startsWith('E:') ||
    entries.length !== 1 ||
    !entry.id ||
    stage.refMap.entities[refId] !== entry.id ||
    (entry.name !== name && !entry.aliases.includes(name)) ||
    (project ? entry.type !== 'project' : entry.type !== 'company' && entry.type !== 'organization')
  )
    return undefined;
  return entry.id;
}

export const targetVersion = 'stage3@v14';

// An issuer, a verb, a project and a concrete item must have distinct
// literal spans in one clause. A longer object can contain the project,
// but cannot donate an ID that belongs to the longer expression.
export function decisionSpan(
  fact: { subject: string; predicate: string; object: string; quote: string; objectEntityId?: string | null },
  project: string,
  cue: string,
  matter: string,
): [number, number] | undefined {
  const { subject, predicate, object, quote } = fact;
  // The target form has only two supported decision types. An application
  // for approval is not itself an approval, even if the cue was shortened.
  if (
    (cue !== '批准' && cue !== '验收') ||
    /(?:拟|待|申请|请求|等待|争取|尚需|准备|能否|希望)(?:批准|验收)/u.test(quote)
  )
    return;
  if (project.length < 3 || !predicate.includes(cue) || !object.includes(project)) return;
  if (fact.objectEntityId != null && (!fact.objectEntityId || object !== project)) return;
  const spans: [number, number][] = [];
  for (const label of [subject, cue, project, matter]) {
    const start = quote.indexOf(label);
    const end = start + label.length;
    if (start < 0 || start !== quote.lastIndexOf(label) || spans.some(([l, r]) => l < end && start < r))
      return;
    spans.push([start, end]);
  }
  const full = quote.slice(Math.min(...spans.map(([l]) => l)), Math.max(...spans.map(([, r]) => r)));
  if (/[，,；;。！？!?\n]/u.test(full)) return;
  return spans[2];
}
