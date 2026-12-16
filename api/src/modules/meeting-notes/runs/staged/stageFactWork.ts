import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { StageRelation } from '../../../content-library/index.js';
import type { Stage0Result } from './stage0.js';
import type { S3Fact } from './stage3.js';
import { eligibleSubject } from '../../scope/scopeDiscovery.js';
import { meetingNames } from '../../scope/subjectGrowth.js';

const workRole = z.enum(['project', 'provider', 'recipient']);
export const factWorkSchema = z
  .object({
    role: workRole,
    cue: z.string().trim().min(1).max(60),
    deliverable: z.string().trim().min(2).max(80),
  })
  .strict();
export type FactWork = z.infer<typeof factWorkSchema>;
const offset = z.number().int().min(0).max(300);
const position = z.tuple([offset, offset]);
type Identity = { workspace: string; meeting: string; runId: string };
const snapshot = z
  .array(
    z
      .object({ role: workRole, cue: position, item: position, hash: z.string().regex(/^[a-f0-9]{64}$/) })
      .strict(),
  )
  .max(64);
type Triple = Pick<StageRelation, 'subject' | 'predicate' | 'object' | 'quote' | 'turns'>;
const sentences = new Intl.Segmenter('zh', { granularity: 'sentence' });
const phrase = (s: string) => s.trim().replace(/[。！？.!?]+$/u, '');
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

// This optional evidence never changes the underlying fact. Each of the three
// fragments must have a distinct verbatim position in the same utterance.
function signer(ctx: Identity, stage: Stage0Result) {
  const source = digest(stage.turns.map((t) => t.text));
  return ({ role, cue, deliverable }: FactWork, f: Triple) => {
    if (!ctx.workspace || !ctx.meeting || !ctx.runId || !Array.isArray(f.turns) || f.turns.length !== 1)
      return;
    const [turn] = f.turns;
    const { subject, predicate, object, quote } = f;
    if (!Number.isInteger(turn) || turn < 1 || !quote || quote.length < 6 || quote.length > 300) return;
    const text = stage.turns[turn - 1]?.text;
    if (
      !text ||
      text.includes('<!--') ||
      text.includes('-->') ||
      text.indexOf(quote) < 0 ||
      text.indexOf(quote) !== text.lastIndexOf(quote)
    )
      return;
    if (![...sentences.segment(text)].some((s) => phrase(s.segment) === phrase(quote))) return;
    const value = quote.normalize('NFKC').toLowerCase();
    if (
      !subject ||
      !predicate ||
      !object ||
      !eligibleSubject(subject, value, text) ||
      !eligibleSubject(deliverable, value, text)
    )
      return;
    const spans = [subject, cue, deliverable]
      .map((s) => ({
        start: quote.indexOf(s),
        end: quote.indexOf(s) + s.length,
        unique: quote.indexOf(s) === quote.lastIndexOf(s),
      }))
      .sort((a, b) => a.start - b.start);
    if (
      spans.some((s) => s.start < 0 || !s.unique) ||
      spans[0].end > spans[1].start ||
      spans[1].end > spans[2].start
    )
      return;
    const kind = role === 'project' ? 'project' : 'client';
    const names = meetingNames({
      id: ctx.meeting,
      title: '',
      text,
      date: null,
      names: [{ name: subject, kind }],
    });
    if (!(role === 'project' ? names.projects : names.clients).includes(subject)) return;
    const range = (s: string): [number, number] => [quote.indexOf(s), quote.indexOf(s) + s.length];
    return {
      role,
      cue: range(cue),
      item: range(deliverable),
      hash: digest([
        ctx.workspace,
        ctx.meeting,
        ctx.runId,
        source,
        role,
        cue,
        deliverable,
        turn,
        subject,
        predicate,
        object,
        quote,
      ]),
    };
  };
}
export function snapshotFactWork(ctx: Identity, stage: Stage0Result, facts: S3Fact[]) {
  const sign = signer(ctx, stage);
  const out: z.infer<typeof snapshot> = [];
  for (const f of facts) {
    if (!f.work || !f.quote) continue;
    const row = sign(f.work, {
      subject: f.subject.name,
      predicate: f.predicate,
      object: typeof f.object === 'string' ? f.object : f.object.name,
      quote: f.quote,
      turns: f.anchorTurns,
    });
    if (row) out.push(row);
  }
  return out.length <= 64 ? out : [];
}

export function restoreFactWork(
  ctx: Identity,
  stage: Stage0Result,
  raw: unknown,
  facts: StageRelation[],
  when: string,
  at: string,
) {
  const parsed = snapshot.safeParse(raw);
  if (!parsed.success || !parsed.data.length || !when || !at || at < when) return [];
  const sign = signer(ctx, stage);
  const rows = [...new Map(parsed.data.map((row) => [row.hash, row])).values()];
  const matches = facts.flatMap((f) => {
    if (
      !f.id ||
      f.workspaceId !== ctx.workspace ||
      f.meetingId !== ctx.meeting ||
      f.runId !== ctx.runId ||
      !f.createdAt ||
      f.createdAt < when ||
      f.createdAt > at
    )
      return [];
    if (typeof f.quote !== 'string') return [];
    const hits = rows.filter((row) => {
      const signed = sign(
        { role: row.role, cue: f.quote.slice(...row.cue), deliverable: f.quote.slice(...row.item) },
        f,
      );
      return signed && JSON.stringify(signed) === JSON.stringify(row);
    });
    if (hits.length !== 1) return [];
    return [
      {
        workspace: ctx.workspace,
        meeting: ctx.meeting,
        key: 'stage.fact:' + f.id,
        at,
        action: f.quote,
        quote: f.quote,
        deliverable: f.quote.slice(...hits[0].item),
        [hits[0].role]: f.subject,
      },
    ];
  });
  return matches;
}
