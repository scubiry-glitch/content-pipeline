import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { meetingFamilies, type SubjectClaim } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { spokenDirectory } from '../../../src/modules/meeting-notes/scope/spokenParties.js';
import { sourceLocator, type readActionAnchors } from '../../../src/modules/meeting-notes/scope/actionSources.js';

type Doc = BusinessMeeting & { workspace: string };
type Anchors = Awaited<ReturnType<typeof readActionAnchors>>;
type Judge = (xs: unknown[], mode: 'dialogue' | 'check-dialogue') => Promise<string[]>;
type Link = {
  workspace: string;
  meeting: string;
  when: string;
  key: string;
  turn: number;
  kind: BusinessScope['kind'];
  name: string;
  role: string;
  adjacent: boolean;
  control: boolean;
  supported: boolean;
  insensitive: boolean;
  verified: boolean;
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const clean = (s: string) => norm(s.replace(/<!--[\s\S]*?-->/g, ''));
function windowCases(d: Doc, anchors: Anchors, claims: SubjectClaim[], blocked: string[]) {
  const names = new Map<string, BusinessScope>();
  for (const c of claims) {
    if (c.workspaceId !== d.workspace || c.meetingId !== d.id || !c.sourceId) continue;
    const name = norm(c.name),
      id = c.kind + ':' + name;
    names.set(id, { id, name, kind: c.kind, status: 'active' });
  }
  if (!names.size) return [];
  const parties = (['project', 'client'] as const).flatMap(
    (k) => spokenDirectory([...names.values()], blocked, k).parties,
  );
  const locate = sourceLocator(d.text);
  const body = buildStage0({ content: d.text }).turns;
  const actions = d.nodes.flatMap((n) => {
    if (
      !n.key ||
      !n.originalAction ||
      !n.sourceText ||
      !n.quote ||
      !['mn.commitment', 'mn.decision'].includes(n.kind)
    )
      return [];
    const action = norm(n.sourceText),
      quote = norm(n.quote);
    if (!action || action.length > 300 || quote.length > 260) return [];
    const proof = locate(
      quote,
      anchors
        .filter((a) => a.workspace === d.workspace && a.meeting === d.id && a.key === n.key)
        .flatMap((a) => a.turns),
    );
    return proof ? [{ ...proof, action, quote, key: n.key }] : [];
  });
  const seen = new Set<string>();
  return actions.flatMap((a) => {
    const i = a.turn - 1;
    const dialogue = [i - 1, i, i + 1].flatMap((j) => {
      const t = body[j];
      if (!t) return [];
      const s = clean(t.text);
      const part =
        j === i
          ? a.context
          : Array.from(s)
              .slice(...(j < i ? [-150] : [0, 150]))
              .join('');
      return part ? [{ 位置: j - i, 发言人: t.speaker ?? '未知', 原话: part }] : [];
    });
    const candidates = parties.filter((p) => dialogue.some((t) => p.locate(t.原话)));
    if (candidates.length !== 1) return [];
    const { s, locate: find } = candidates[0];
    const key = JSON.stringify([a.turn, s.id, a.action]);
    if (seen.has(key)) return [];
    seen.add(key);
    // A distant, separately grounded action tests sensitivity to the work itself.
    // It may also be a valid assignment, so a positive control forces abstention.
    const other = actions
      .filter(
        (b) =>
          Math.abs(b.turn - a.turn) > 1 &&
          b.key !== a.key &&
          b.action !== a.action &&
          b.quote !== a.quote &&
          !find(b.context) &&
          !find(b.action),
      )
      .sort((x, y) => Math.abs(y.turn - a.turn) - Math.abs(x.turn - a.turn) || x.key.localeCompare(y.key))[0];
    const link: Link = {
      workspace: d.workspace,
      meeting: d.id,
      when: d.when,
      key: a.key,
      turn: a.turn,
      kind: s.kind,
      name: s.name,
      role: '',
      adjacent: !find(a.context),
      control: !!other,
      supported: false,
      insensitive: false,
      verified: false,
    };
    return [{ link, dialogue, quote: a.quote, action: a.action, other: other?.action }];
  });
}

// Catalogue and memberships stay out of both prompts. A mention in Stage's
// action summary alone cannot establish a party in the recorded dialogue.
export async function dialogueRoles(
  ws: string,
  docs: Doc[],
  anchors: Anchors,
  claims: SubjectClaim[],
  protectedNames: string[],
  judge: Judge,
) {
  if (!ws) throw Error('dialogue workspace required');
  const rows = docs
    .filter((d) => d.workspace === ws && d.when && d.text)
    .flatMap((d) => windowCases(d, anchors, claims, protectedNames));
  const verdicts = rows.length
    ? await judge(
        rows.map((r) => ({ 对象: r.link.name, 对话: r.dialogue, 本轮引文: r.quote })),
        'dialogue',
      )
    : [];
  if (verdicts.length !== rows.length) throw Error('dialogue count');
  const accepted = rows.filter(({ link }, i) => {
    link.role = verdicts[i];
    return link.kind === 'client' ? ['A', 'B'].includes(link.role) : link.role === 'C';
  });
  const pairs = accepted.filter((r) => r.other);
  const checks = pairs.flatMap(({ link, dialogue, other, action }) =>
    [action, other].map((task) => ({
      待核对行动: task,
      对象: link.name,
      关系: link.role === 'A' ? '提出需求或接收交付' : link.role === 'B' ? '负责交付' : '行动所属项目',
      对话: dialogue,
    })),
  );
  const answers = checks.length ? await judge(checks, 'check-dialogue') : [];
  if (answers.length !== checks.length) throw Error('dialogue verification count');
  pairs.forEach(({ link }, i) => {
    link.supported = answers[2 * i] === 'Y';
    link.insensitive = answers[2 * i + 1] === 'Y';
    link.verified = link.supported && answers[2 * i + 1] === 'N';
  });
  return {
    windows: rows.length,
    adjacent: rows.filter((r) => r.link.adjacent).length,
    links: accepted.map((r) => r.link),
  };
}

type Scope = BusinessScope & { createdAt?: string };
function lookup(l: Link, scopes: Scope[], first: boolean, deny: ReadonlySet<string>) {
  const matches = scopes.filter((s) => [s.name, ...(s.aliases ?? [])].some((n) => norm(n) === l.name));
  if (matches.length !== 1) return;
  const s = matches[0];
  if (s.kind !== l.kind || s.status !== 'active' || deny.has(l.meeting + ':' + s.id)) return;
  if (first && (!s.createdAt || s.createdAt >= l.when || norm(s.name) !== l.name)) return;
  return s;
}

export function resolveRoles(
  ws: string,
  links: Link[],
  scopes: (BusinessScope & { createdAt?: string })[],
  first: boolean,
  deny: ReadonlySet<string>,
) {
  if (!ws) throw Error('dialogue workspace required');
  const out = links.flatMap((l) => {
    if (!l.verified || l.workspace !== ws || !l.when) return [];
    const s = lookup(l, scopes, first, deny);
    if (!s) return [];
    return [{ ...l, scope: s.id }];
  });
  return out.filter(
    (x) =>
      x.kind !== 'project' ||
      !out.some((y) => y.meeting === x.meeting && y.kind === 'project' && y.scope !== x.scope),
  );
}

// Optimistic diagnostic only. Even perfect role classification cannot
// recover meetings without a linkable name. Never emit a tag from this path.
export function dialogueReach(
  ws: string,
  docs: Doc[],
  anchors: Anchors,
  claims: SubjectClaim[],
  protectedNames: string[],
  scopes: Scope[],
  deny: ReadonlySet<string>,
  coverage: { first: Set<string>; back: Set<string> },
  onMention?: (first: boolean, meeting: string, projectIds: string[]) => void,
) {
  if (!ws) throw Error('dialogue workspace required');
  const inputs = docs.filter((d) => d.workspace === ws);
  const families = meetingFamilies(
    inputs,
    new Map(inputs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const windows = inputs.map((d) =>
    d.when && d.text ? windowCases(d, anchors, claims, protectedNames).map((r) => r.link) : [],
  );
  const eligible = windows
    .flat()
    .filter(
      (l) =>
        !scopes.some(
          (s) =>
            [s.name, ...(s.aliases ?? [])].some((n) => norm(n) === l.name) &&
            (s.status !== 'active' || deny.has(l.meeting + ':' + s.id)),
        ),
    );
  const repeatable = (l: Link, first: boolean) =>
    eligible.includes(l) &&
    eligible.some(
      (r) =>
        r.kind === l.kind &&
        r.name === l.name &&
        families.get(r.meeting) !== families.get(l.meeting) &&
        (!first || r.when < l.when),
    );
  function phase(first: boolean) {
    const covered = first ? coverage.first : coverage.back;
    const metrics = {
      baseline: 0,
      open: 0,
      subject: 0,
      window: 0,
      available: 0,
      project: 0,
      control: 0,
      ceiling: 0,
      anyMention: 0,
      repeated: 0,
    };
    const directory = (['project', 'client'] as const).flatMap(
      (kind) =>
        spokenDirectory(first ? scopes.map((s) => ({ ...s, aliases: [] })) : scopes, protectedNames, kind)
          .parties,
    );
    inputs.forEach((d, i) => {
      if (covered.has(d.id)) {
        metrics.baseline++;
        return;
      }
      metrics.open++;
      if (claims.some((c) => c.workspaceId === ws && c.meetingId === d.id && c.name.trim() && c.sourceId))
        metrics.subject++;
      const text = clean(d.text);
      const mentions = directory.filter(
        ({ s, locate }) =>
          s.status === 'active' &&
          !deny.has(d.id + ':' + s.id) &&
          (!first || ((s as Scope).createdAt ?? '~') < d.when) &&
          locate(text),
      );
      if (mentions.length) metrics.anyMention++;
      onMention?.(
        first,
        d.id,
        mentions.flatMap(({ s }) => (s.kind === 'project' ? [s.id] : [])),
      );
      if (windows[i].length) metrics.window++;
      const maps = windows[i].filter((l) => lookup(l, scopes, first, deny));
      if (maps.length) metrics.available++;
      // A repeat provides a possible discovery path, never a resolved scope.
      // Count only misses that cannot already be linked by this window.
      else if (windows[i].some((l) => repeatable(l, first))) metrics.repeated++;
      if (maps.some((l) => l.kind === 'project')) metrics.project++;
      if (maps.some((l) => l.control)) metrics.control++;
    });
    metrics.ceiling = metrics.baseline + metrics.available;
    return metrics;
  }
  return { total: inputs.length, first: phase(true), back: phase(false) };
}
