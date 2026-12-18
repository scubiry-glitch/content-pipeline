import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { StageRelation } from '../../../content-library/index.js';
import type { Stage0Result } from './stage0.js';
import type { S3Fact } from './stage3.js';
import { eligibleSubject } from '../../scope/scopeDiscovery.js';
import { decisionSpan, referencedParty, targetVersion } from './stageProjectTarget.js';
import { meetingNames } from '../../scope/subjectGrowth.js';

// Keep historical signing formats separate. Unknown versions never enable a new role.
const projectVersions = ['stage3@v12', 'stage3@v13', targetVersion];
const clauseVersions = ['stage3@v11', ...projectVersions];
const activityVersions = ['stage3@v10', ...clauseVersions];
export const factWorkVersions = ['stage3@v8', 'stage3@v9', ...activityVersions];
export const supportsActivity = (v?: string) => activityVersions.includes(v ?? '');

const workRole = z.enum(['project', 'provider', 'recipient']);
const roles = workRole.options;
const storedRole = z.enum([...roles, 'participant', 'projectActivity']);
type Role = z.infer<typeof storedRole>;
const fragments = {
  cue: z.string().trim().min(1).max(60),
  deliverable: z.string().trim().min(2).max(80),
};
const name = z.string().trim().min(2).max(80).nullish();
export const factWorkSchema = z.union([
  z.object({ ...fragments, role: workRole }).strict(),
  z
    .object({ ...fragments, project: name, provider: name, recipient: name })
    .strict()
    .refine((w) => roles.some((k) => w[k])),
]);
export type FactWork = z.infer<typeof factWorkSchema>;
export const activitySchema = z
  .object({
    kind: z.enum(['client', 'project']).optional(),
    cue: fragments.cue,
    matter: fragments.deliverable,
    targetProject: z.string().trim().min(3).max(80).optional(),
  })
  .strict()
  .refine((a) => !a.targetProject || a.kind === 'project');
export type FactActivity = z.infer<typeof activitySchema>;
// A common offset format binds either claim to the source without storing names.
type SignedClaim = FactWork | { role: 'participant' | 'projectActivity'; targetProject?: string; cue: string; deliverable: string };
function participation({ kind, cue, matter, targetProject }: FactActivity): SignedClaim {
  return { role: kind === 'project' ? 'projectActivity' : 'participant', cue, deliverable: matter, targetProject };
}
const offset = z.number().int().min(0).max(300);
const position = z.tuple([offset, offset]);
type Identity = { workspace: string; meeting: string; runId: string; promptVersion?: string };
const snapshot = z
  .array(
    z
      .object({
        role: storedRole.optional(),
        project: position.optional(),
        provider: position.optional(),
        recipient: position.optional(),
        cue: position,
        item: position,
        target: position.optional(),
        hash: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict()
      .refine((row) => !!row.role !== roles.some((k) => row[k])),
  )
  .max(64);
type Stored = z.infer<typeof snapshot>[number];
type Triple = Pick<StageRelation, 'subject' | 'predicate' | 'object' | 'quote' | 'turns' | 'subjectEntityId' | 'objectEntityId'>;
const sentences = new Intl.Segmenter('zh', { granularity: 'sentence' });
const phrase = (s: string) => s.trim().replace(/[。！？.!?]+$/u, '');
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

// The model supplies the role and all literal spans. Recover the surrounding
// sentence only to check the excerpt, never to add parties or complete a claim.
export function factSentence(text: string, quote: string, version?: string) {
  return evidenceSentence(text, quote, clauseVersions.includes(version ?? ''));
}

export function evidenceSentence(text: string, quote: string, allowClause: boolean) {
  if (
    !text ||
    !quote ||
    quote.length < 6 ||
    quote.length > 300 ||
    text.includes('<!--') ||
    text.includes('-->') ||
    text.indexOf(quote) < 0 ||
    text.indexOf(quote) !== text.lastIndexOf(quote)
  )
    return;
  const sentence = [...sentences.segment(text)].find((s) => s.segment.includes(quote))?.segment.trim();
  if (!sentence) return;
  const whole = phrase(sentence) === phrase(quote);
  if (!allowClause) return whole ? sentence : undefined;
  if (sentence.length > 300 || quote.length > 80) return;
  if (
    !whole &&
    !phrase(sentence)
      .split(/[，,；;]/u)
      .some((c) => c.trim() === phrase(quote))
  )
    return;
  // A positive clause alone may describe a condition, reported speech or a
  // withdrawn plan. Keep the same vetoes on a full quotation and a short one.
  if (
    /如果|假如|一旦|除非|若|才会|前提|取决于|据说|消息称|转述|待定|可能|否认|不|未|没有|并非|取消|作废|撤回|撤销|暂停|终止|退出|更正|改由|仅供参考|[?？“”「」"]/u.test(
      sentence,
    )
  )
    return;
  return sentence;
}

// All roles belong to one delivery. For parallel orders, locate the verb
// within the clause naming the parties. Keep v8's unique sentence spans.
function locate(quote: string, work: SignedClaim, parties: Partial<Record<Role, string>>) {
  const { cue, deliverable } = work;
  const legacy = 'role' in work;
  const values = Object.values(parties);
  const clauses = [...quote.matchAll(/[^，,；;]+/gu)];
  let start = 0,
    source = quote;
  if (
    'role' in work &&
    (work.role === 'participant' || work.role === 'projectActivity') &&
    !clauses.some((c) => [...values, deliverable, cue].every((v) => c[0].includes(v)))
  )
    return;
  if (!legacy && clauses.length > 1) {
    const matches = clauses.filter((c) => [...values, deliverable, cue].every((v) => c[0].includes(v)));
    if (matches.length === 1) {
      source = matches[0][0];
      start = matches[0].index!;
    } else {
      // A fronted item may precede a comma. Do not join distinct orders.
      if (
        clauses.length !== 2 ||
        !/^[,，]$/u.test(quote[clauses[1].index! - 1]) ||
        !clauses[0][0].trim().endsWith(deliverable) ||
        !(parties.provider || parties.recipient) ||
        (parties.project
          ? !clauses[0][0].trim().startsWith(parties.project)
          : clauses[0][0].trim() !== deliverable) ||
        ![cue, parties.provider, parties.recipient].every((s) => !s || clauses[1][0].includes(s))
      )
        return;
    }
  }
  const spans: Partial<Record<Role | 'cue' | 'item', [number, number]>> = {};
  const parts = { ...parties, cue, item: deliverable };
  for (const key of [...storedRole.options, 'cue', 'item'] as const) {
    const value = parts[key];
    if (!value) continue;
    const pos = source.indexOf(value);
    if (pos < 0 || pos !== source.lastIndexOf(value)) return;
    const a = start + pos,
      b = a + value.length;
    if (Object.values(spans).some(([l, r]) => l < b && a < r)) return;
    spans[key] = [a, b];
  }
  if (!spans.cue || !spans.item) return;
  const { cue: verb, item, ...positions } = spans;
  return { ...(legacy ? { role: work.role } : positions), cue: verb, item };
}
function signer(ctx: Identity, stage: Stage0Result) {
  const source = digest(stage.turns.map((t) => t.text));
  return (work: SignedClaim, f: Triple): Stored | undefined => {
    const { cue, deliverable } = work;
    if ('role' in work && work.role === 'projectActivity' && !projectVersions.includes(ctx.promptVersion ?? '')) return;
    if (!ctx.workspace || !ctx.meeting || !ctx.runId || !Array.isArray(f.turns) || f.turns.length !== 1)
      return;
    const [turn] = f.turns;
    const { subject, predicate, object, quote } = f;
    if (!Number.isInteger(turn) || turn < 1 || !quote) return;
    const original = stage.turns[turn - 1];
    if (!original || original.n !== turn || original.text.includes('<!--') || original.text.includes('-->')) return;
    // Keep the unique absolute offset for the signature. Scope the sentence
    // and its vetoes to just the recorded voice that made this statement.
    let text = original.text;
    if (original.speechSpans) {
      const start = text.indexOf(quote);
      if (start < 0 || start !== text.lastIndexOf(quote)) return;
      const matches = original.speechSpans.filter((s) => s.from <= start && start + quote.length <= s.to);
      if (matches.length !== 1) return;
      text = text.slice(matches[0].from, matches[0].to);
    }
    if (!factSentence(text, quote, ctx.promptVersion)) return;
    const value = quote.normalize('NFKC').toLowerCase();
    if (
      !subject ||
      !predicate ||
      !object ||
      !eligibleSubject(subject, value, text) ||
      !eligibleSubject(deliverable, value, text)
    )
      return;
    if (
      'role' in work &&
      (work.role === 'participant' || work.role === 'projectActivity') &&
      (!/\p{L}/u.test(cue) || /未|否认|没有|并非|取消|退出|作废|仅供参考|终止合作/u.test(quote))
    )
      return;
    const target = 'targetProject' in work ? work.targetProject : undefined;
    const span = target && decisionSpan(f, target, cue, deliverable);
    if (target && (ctx.promptVersion !== targetVersion || !span)) return;
    const parties: Partial<Record<Role, string>> = {};
    if ('role' in work) parties[work.role] = target ?? subject;
    else for (const k of roles) if (work[k]) parties[k] = work[k];
    const values = Object.values(parties);
    if (
      !values.includes(target ?? subject) ||
      new Set(values.map((s) => s.normalize('NFKC').toLowerCase())).size !== values.length
    )
      return;
    const positions = locate(quote, work, parties);
    if (!positions) return;
    for (const k of storedRole.options) {
      const name = parties[k];
      if (!name) continue;
      if (!eligibleSubject(name, value, text)) return;
      const kind = k === 'project' || k === 'projectActivity' ? 'project' : 'client';
      const names = meetingNames({ id: ctx.meeting, title: '', text, date: null, names: [{ name, kind }] });
      if (!(kind === 'project' ? names.projects : names.clients).includes(name)) return;
    }
    return {
      ...positions,
      ...(span ? { target: span } : {}),
      hash: digest([
        ctx.workspace,
        ctx.meeting,
        ctx.runId,
        ...(clauseVersions.includes(ctx.promptVersion ?? '')
          ? [ctx.promptVersion]
          : []),
        source,
        ...(target ? [target, f.subjectEntityId ?? null, f.objectEntityId ?? null] : []),
        'role' in work ? work.role : roles.map((k) => parties[k] ?? null),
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
  return captureFactWork(ctx, stage, facts).factWork;
}

// Counts describe parsed claims, not model accuracy. Do not log the texts
// that failed grounding, or turn an empty snapshot into a missing run.
export function captureFactWork(ctx: Identity, stage: Stage0Result, facts: S3Fact[]) {
  const sign = signer(ctx, stage);
  const counts = { claims: 0, quoted: 0, grounded: 0, retained: 0 };
  // A second summary of the same source item cannot reverse the parties
  // or reassign its project. Keep distinct items in the sentence independent.
  const groups = new Map<string, Stored[]>();
  for (const f of facts) {
    const claim = f.work ?? (f.activity && participation(f.activity));
    if (!claim) continue;
    counts.claims++;
    if (!f.quote) continue;
    counts.quoted++;
    // Only historical activity was implicitly institutional.
    if (f.activity && projectVersions.includes(ctx.promptVersion ?? '') && !f.activity.kind) continue;
    // Explicit identity evidence cannot silently degrade to a name-only
    // claim. The signer independently checks the literal party and role.
    const target = f.activity?.targetProject;
    const project = 'role' in claim
      ? claim.role === 'project' || (claim.role === 'projectActivity' && !target)
      : claim.project === f.subject.name;
    const subjectEntityId = referencedParty(stage, f.subject, project);
    const objectEntityId = target && typeof f.object !== 'string' ? referencedParty(stage, f.object, true) : null;
    if (subjectEntityId === undefined || objectEntityId === undefined) continue;
    const row = sign(claim, {
      subject: f.subject.name,
      subjectEntityId,
      objectEntityId,
      predicate: f.predicate,
      object: typeof f.object === 'string' ? f.object : f.object.name,
      quote: f.quote,
      turns: f.anchorTurns,
    });
    if (!row) continue;
    counts.grounded++;
    const turn = f.anchorTurns[0];
    const begin = stage.turns[turn - 1].text.indexOf(f.quote);
    const key = row.role ? row.hash : JSON.stringify([turn, ...row.item.map((i) => i + begin)]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const out = [...groups.values()].flatMap((rows) => {
    // The group already fixes the absolute item start in its turn. Compare
    // parties relative to that item even when excerpts begin at different offsets.
    const claims = roles.map(
      (k) => new Set(rows.flatMap((r) => (r[k] ? [r[k].map((i) => i - r.item[0]).join(':')] : []))),
    );
    if (claims.some((s) => s.size > 1)) return [];
    const spans = claims.flatMap((s) => [...s]);
    return new Set(spans).size === spans.length ? rows : [];
  });
  const factWork = out.length <= 64 ? out : [];
  counts.retained = factWork.length;
  return { factWork, factWorkCounts: counts };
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
    const hits = rows.flatMap((row) => {
      const parties: Partial<Record<Role, string>> = {};
      const targetProject = row.target ? f.quote.slice(...row.target) : undefined;
      if (row.target && row.role !== 'projectActivity') return [];
      if (row.role) parties[row.role] = targetProject ?? f.subject;
      else for (const k of roles) if (row[k]) parties[k] = f.quote.slice(...row[k]);
      const cue = f.quote.slice(...row.cue);
      const item = f.quote.slice(...row.item);
      const work =
        row.role === 'participant' || row.role === 'projectActivity'
          ? activitySchema
              .transform(participation)
              .safeParse({ kind: row.role === 'projectActivity' ? 'project' : 'client', cue, matter: item, targetProject })
          : factWorkSchema.safeParse({
              ...(row.role ? { role: row.role } : parties),
              cue,
              deliverable: item,
            });
      if (!work.success) return [];
      const signed = sign(work.data, f);
      return signed && JSON.stringify(signed) === JSON.stringify(row)
        ? [{ parties, targetProject, deliverable: work.data.deliverable, itemStart: row.item[0] }]
        : [];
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
        turn: f.turns[0],
        itemStart: stage.turns[f.turns[0] - 1].text.indexOf(f.quote) + hits[0].itemStart,
        deliverable: hits[0].deliverable,
        ...hits[0].parties,
        ...(hits[0].targetProject ? { targetProject: true as const } : {}),
      },
    ];
  });
  return matches;
}
