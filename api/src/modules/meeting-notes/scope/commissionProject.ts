import { createHash } from 'node:crypto';
import { classificationIdentity } from './classificationIdentity.js';
import type { DeliveryPolicy, GrowthTag, DeliveryScope } from './deliveryGrowth.js';
import type { DeliveryProof } from './deliveryScopes.js';
import { eligibleSubject } from './scopeDiscovery.js';

const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
type Witness = DeliveryProof & { context: NonNullable<DeliveryProof['context']> };

// A short, quoted business objective can identify an unnamed commission. Its
// label alone must never establish continuity, even after automatic creation.
export function commissionProjects(
  rows: DeliveryProof[],
  scopes: DeliveryScope[],
  policy: DeliveryPolicy,
  prior: GrowthTag[],
  independent: (a: DeliveryProof, b: DeliveryProof) => boolean,
  usable: (p: DeliveryProof, project?: string) => boolean,
) {
  const resolve = classificationIdentity(scopes, policy);
  const goals = new Map<string, Witness[]>();
  const byMeeting = new Map<string, Set<string>>();
  const named = new Set<string>();
  for (const p of rows) {
    if (p.project) named.add(norm(p.deliverable));
    if (!p.context) continue;
    const key = norm(p.context.objective.value);
    const group = goals.get(key) ?? [];
    group.push(p as Witness);
    goals.set(key, group);
    const seen = byMeeting.get(p.meeting) ?? new Set();
    seen.add(key);
    byMeeting.set(p.meeting, seen);
  }
  const result: GrowthTag[] = [];
  for (const [goal, group] of goals) {
    if (group.length < 2 || !/\p{L}{2}/u.test(goal) || /\d{7}/.test(goal) || !eligibleSubject(goal, goal))
      continue;
    // Keep contradictory evidence visible even if that source was excluded
    // from voting. Never join across a change of terms or explicit parties.
    if (group.some((p) => !/^[\p{L}\p{N} ·-]{6,40}$/u.test(p.context.objective.value))) continue;
    const first = group[0].context;
    const issuer = norm(first.commissioner.value);
    const acceptance = norm(first.acceptance.value);
    if (
      group.some(
        (p) =>
          norm(p.context.commissioner.value) !== issuer ||
          norm(p.context.acceptance.value) !== acceptance ||
          goal.includes(norm(p.deliverable)) ||
          norm(p.deliverable).includes(goal),
      )
    )
      continue;
    const parties = (role: 'provider' | 'recipient') =>
      new Set(group.flatMap((p) => (p[role] ? [norm(p[role]!)] : [])));
    const providers = parties('provider'),
      recipients = parties('recipient');
    if (providers.size > 1 || recipients.size > 1) continue;
    if (goal.includes(issuer) || issuer.includes(goal) || goal.includes(acceptance)) continue;
    const commissionKey = createHash('sha256')
      .update(JSON.stringify([policy.workspace, issuer, goal, acceptance, [...providers], [...recipients]]))
      .digest('hex');
    const owned = scopes.filter((s) => s.commissionKey === commissionKey);
    const existing = owned[0];
    if (
      owned.length > 1 ||
      (existing &&
        (!existing.deliveryOrigin ||
          existing.kind !== 'project' ||
          existing.status !== 'active' ||
          norm(existing.name) !== goal ||
          existing.parentId ||
          existing.entityId ||
          existing.ownerEntity ||
          scopes.some((s) => s.parentId === existing.id)))
    )
      continue;
    if (
      prior.some((t) => norm(t.name) === goal) ||
      scopes.some((s) => {
        const n = norm(s.name);
        return s !== existing && n.length >= 2 && (n.includes(goal) || goal.includes(n));
      })
    )
      continue;
    const namedRows = group.filter((p) => p.project);
    if (namedRows.length) {
      // The objective has independent witnesses before it is associated with
      // a directory entry. Require a repeat of one of those actual products.
      const source = namedRows[0];
      const entry = scopes.find((s) => norm(s.name) === norm(source.project!));
      if (
        !entry ||
        entry.kind !== 'project' ||
        entry.status !== 'active' ||
        entry.deliveryOrigin ||
        entry.commissionKey ||
        entry.ownerEntity ||
        scopes.some((s) => s.parentId === entry.id)
      )
        continue;
      const direct = prior.find((t) => t.kind === 'project' && t.id === entry.id);
      if (
        !direct ||
        namedRows.some((p) => norm(p.project!) !== norm(entry.name) || !direct.meetings.includes(p.meeting))
      )
        continue;
      const products = new Set(group.map((p) => norm(p.deliverable)));
      const sameTerms = new Set<DeliveryProof>(group);
      if (rows.some((p) => products.has(norm(p.deliverable)) && !sameTerms.has(p))) continue;
      if (
        group.some((p) => {
          const origin = resolve('project', goal, p.meeting);
          return (
            !origin ||
            origin.id !== existing?.id ||
            !usable(p, entry.name) ||
            byMeeting.get(p.meeting)?.size !== 1 ||
            policy.manualProjects.has(p.meeting) ||
            resolve('project', entry.name, p.meeting)?.id !== entry.id ||
            norm(p.provider ?? '') !== norm(source.provider ?? '') ||
            norm(p.recipient ?? '') !== norm(source.recipient ?? '') ||
            prior.some((t) => t.kind === 'project' && t.id !== entry.id && t.meetings.includes(p.meeting))
          );
        })
      )
        continue;
      const unnamed = group.filter((p) => !p.project);
      const supported = unnamed.filter((p) =>
        unnamed.some(
          (q) =>
            independent(p, q) &&
            norm(p.deliverable) !== norm(q.deliverable) &&
            namedRows.some(
              (r) =>
                independent(r, p) &&
                independent(r, q) &&
                [norm(p.deliverable), norm(q.deliverable)].includes(norm(r.deliverable)),
            ),
        ),
      );
      if (supported.length) {
        result.push({ ...direct, meetings: [...new Set(supported.map((p) => p.meeting))].sort() });
      }
      continue;
    }
    if (group.some((p) => named.has(norm(p.deliverable)))) continue;
    if (
      group.some((p) => {
        const lock = policy.manualProjects.get(p.meeting);
        return (
          (lock && lock !== existing?.id) ||
          prior.some((t) => t.kind === 'project' && t.meetings.includes(p.meeting))
        );
      })
    )
      continue;
    const witnesses = group.filter((p) => {
      if (!usable(p) || policy.manualProjects.has(p.meeting) || byMeeting.get(p.meeting)?.size !== 1)
        return false;
      const resolved = resolve('project', goal, p.meeting);
      return !!resolved && resolved.id === existing?.id;
    });
    const supported = witnesses.filter((p) =>
      witnesses.some((q) => independent(p, q) && norm(p.deliverable) !== norm(q.deliverable)),
    );
    const meetings = [...new Set(supported.map((p) => p.meeting))].sort();
    if (meetings.length < 2) continue;
    const name = existing?.name ?? supported.map((p) => p.context.objective.value).sort()[0];
    result.push({ kind: 'project', name, id: existing?.id, deliveryOrigin: true, commissionKey, meetings });
  }
  return result;
}
