import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';

const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const sentenceEnd = /[。!?;\r\n]/;
const veto = /仅提及|只举例|举例|比如|例如|备选|不参与|不属于|不涉及|无关|不归属|排除在外/;
type Role = 'provider' | 'recipient';
type Witness = { role: Role; object: string };
type Group = { kind: BusinessScope['kind']; name: string; evidence: string[] };

// A role is local to a single action. Never infer identity, scope or an enduring
// relationship for the other party from model output.
export function readDelivery(
  action: string,
  raw: string,
  party: string,
  response: string,
  otherNames: string[],
): Witness | undefined {
  if (/[\n\r]/.test(response)) return;
  const fields = response.split('|').map(norm);
  if (fields.length !== 3 || fields.some((t) => !t)) return;
  const [from, to, object] = fields;
  const name = norm(party),
    statement = norm(action);
  if (name.length < 2 || from === to || (from !== name && to !== name) || veto.test(statement)) return;
  if ([from, to].some((t) => t !== '-' && !statement.includes(t))) return;
  if (
    object.length < 2 ||
    object.length > 12 ||
    !/\p{L}/u.test(object) ||
    !statement.includes(object) ||
    [name, from, to, ...otherNames].some(
      (n) => n !== '-' && n.length >= 2 && (object.includes(n) || n.includes(object)),
    )
  )
    return;
  const longer = otherNames.filter((n) => n !== name && n.includes(name)).sort((a, b) => b.length - a.length);
  const mask = (s: string) => longer.reduce((t, n) => t.replaceAll(n, ' '.repeat(n.length)), s);
  const standalone = (s: string) =>
    /^[a-z0-9]+$/.test(name) ? s.split(/[^a-z0-9]+/).includes(name) : s.includes(name);
  if (!standalone(mask(statement))) return;
  const transcript = mask(norm(raw));
  for (let at = transcript.indexOf(name); at >= 0; at = transcript.indexOf(name, at + name.length)) {
    if (
      /^[a-z0-9]+$/.test(name) &&
      (/[a-z0-9]/.test(transcript[at - 1] ?? '') || /[a-z0-9]/.test(transcript[at + name.length] ?? ''))
    )
      continue;
    const left = transcript
      .slice(Math.max(0, at - 120), at)
      .split(sentenceEnd)
      .pop()!;
    const right = transcript.slice(at + name.length, at + name.length + 120).split(sentenceEnd, 1)[0];
    const fragment = left + name + right;
    if (fragment.includes(object) && !veto.test(fragment))
      return { role: from === name ? 'provider' : 'recipient', object };
  }
}

export async function deliveryEvidence(
  docs: BusinessMeeting[],
  catalog: BusinessScope[],
  groups: Group[],
  deny: ReadonlySet<string>,
  judge: (statements: string[]) => Promise<string[]>,
) {
  const names = new Map<string, Set<BusinessScope>>();
  for (const s of catalog)
    for (const n of [s.name, ...(s.aliases ?? [])].map(norm)) {
      if (n.length < 2) continue;
      if (!names.has(n)) names.set(n, new Set());
      names.get(n)!.add(s);
    }
  const candidates = new Map<string, Set<string>>();
  for (const g of groups)
    if (g.kind === 'client')
      for (const id of g.evidence) {
        if (!candidates.has(id)) candidates.set(id, new Set());
        candidates.get(id)!.add(norm(g.name));
      }
  const inputs = new Map<string, number>();
  const checks: {
    m: BusinessMeeting;
    name: string;
    node: string;
    action: string;
    i: number;
    scope?: string;
  }[] = [];
  for (const m of docs) {
    if (!m.when || !m.text.trim()) continue;
    const raw = norm(m.text);
    const actions = m.nodes
      .filter((t) => t.kind === 'mn.commitment' || t.kind === 'mn.decision')
      .sort((a, b) => Number(b.kind === 'mn.commitment') - Number(a.kind === 'mn.commitment'));
    const add = (name: string, scope?: string) => {
      if (name.length < 2 || !raw.includes(name)) return;
      const nested = scope ? [...names.keys()].filter((n) => n !== name && n.includes(name)) : [];
      const independent = (v: string) => nested.reduce((t, n) => t.replaceAll(n, ' '), v).includes(name);
      if (!independent(raw)) return;
      const used = new Set<string>();
      for (const t of actions) {
        const action = t.text.trim().slice(0, 240);
        if (!independent(norm(action)) || used.has(action)) continue;
        used.add(action);
        if (!inputs.has(action)) inputs.set(action, inputs.size);
        checks.push({ m, name, node: t.key, action, i: inputs.get(action)!, scope });
        if (used.size === 2) break;
      }
    };
    // Blind discovery checks never consult the current catalog, even for aliases.
    for (const n of candidates.get(m.id) ?? []) add(n);
    for (const [n, owners] of names) {
      const [s] = owners;
      if (owners.size === 1 && s.kind === 'client' && s.status === 'active') add(n, s.id);
    }
  }
  const answers = await judge([...inputs.keys()]);
  const approved = new Map<string, Witness & { meeting: string; scope: string; node: string }>();
  const rejected = new Set<string>(),
    seen = new Set<string>(),
    verified = new Set<string>();
  const key = (m: string, n: string) => JSON.stringify([m, n]);
  if (answers.length === inputs.size)
    for (const { m, name, node, action, i, scope } of checks) {
      if (!scope) seen.add(key(m.id, name));
      const result = readDelivery(action, m.text, name, answers[i], scope ? [...names.keys()] : []);
      if (!result) continue;
      if (!scope) {
        verified.add(key(m.id, name));
        continue;
      }
      const id = m.id + ':' + scope;
      if (deny.has(id)) rejected.add(id);
      else if (!approved.has(id)) approved.set(id, { meeting: m.id, scope, node, ...result });
    }
  return {
    links: [...approved.values()],
    allowed: (m: string, n: string) => verified.has(key(m, norm(n))),
    stats: {
      statements: inputs.size,
      checked: seen.size,
      active: verified.size,
      linked: approved.size,
      excluded: rejected.size,
    },
  };
}
