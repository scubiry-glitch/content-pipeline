import { visibleActivityTurns } from './activityTurns.js';
import { visibleFields } from './visibility.js';
import { buildStage0 } from '../runs/staged/stage0.js';
import type { BusinessMeeting, BusinessScope } from './businessScope.js';
import { workTerms } from './workProfiles.js';

type Entry = BusinessMeeting & { workspace: string };
type Quote = { turn: number; statement: number; text: string; name: string; support: number };
type Case = { 机构: string; 原话: [number, string][] };
type Judge = (cases: Case[]) => Promise<string[]>;
export type SpokenLink = {
  meeting: string;
  scope: string;
  turn: number;
  statement: number;
  otherTurn: number;
  otherStatement: number;
  corroboratedTerm: boolean;
};

const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const compact = (s: string) => norm(s).replace(/\s+/g, '');
const occurs = (s: string, n: string) =>
  s.includes(n) && (!/^[a-z0-9]+$/.test(n) || s.split(/[^a-z0-9]+/).includes(n));
const withdrawn = /不参与|不涉及|不属于|排除在外|不再合作|不再参与|无关/;
const context = /引用|仅供|参考|参照|类比|备选|例如|比如|举例|未入选|仅提及|模仿|取经|借鉴/;
const generic =
  /^(公司|企业|集团|客户|部门|项目|工作|平台|银行|组织|机构|对方|我方|总部|团队|个人|政府|我们|业务|产品|行业|合作方|相关方|负责人|其他)$/;
export function spokenDirectory(
  scopes: BusinessScope[],
  protectedNames: string[],
  kind: BusinessScope['kind'] = 'client',
) {
  const blocked = new Set(protectedNames.map(norm));
  const labels = scopes
    .flatMap((s) =>
      [...new Set([s.name, ...(s.aliases ?? [])].map(norm))]
        .filter((n) => n.length >= 2 && n.length <= 80 && /\p{L}/u.test(n))
        .map((n) => ({ s, n })),
    )
    .sort((a, b) => b.n.length - a.n.length);
  const parties = scopes
    .filter((s) => s.kind === kind)
    .flatMap((s) => {
      const names = labels
        .filter(
          (l) =>
            l.s === s &&
            !blocked.has(l.n) &&
            !generic.test(l.n) &&
            !labels.some((x) => x.s !== s && x.n === l.n),
        )
        .map((l) => l.n);
      if (!names.length) return [];
      const nested = [...new Set([...labels.filter((l) => l.s !== s).map((l) => l.n), ...blocked])]
        .filter((long) => names.some((n) => long.includes(n)))
        .sort((a, b) => b.length - a.length);
      function locate(text: string) {
        if (!names.some((n) => occurs(text, n))) return;
        const masked = nested.reduce((v, l) => v.replaceAll(l, ' '.repeat(l.length)), text);
        for (const name of names) {
          for (let pos = masked.indexOf(name); pos >= 0; pos = masked.indexOf(name, pos + 1)) {
            if (
              /^[a-z0-9]+$/.test(name) &&
              /[a-z0-9]/.test(masked.charAt(pos - 1) + masked.charAt(pos + name.length))
            )
              continue;
            return { name, pos };
          }
        }
      }
      return [{ s, locate }];
    });
  return { parties, labels };
}

function select(m: Entry, index: ReturnType<typeof spokenDirectory>, deny: ReadonlySet<string>) {
  const { parties, labels } = index;
  const title = norm(m.title);
  const turns = visibleActivityTurns(m.text, buildStage0({ content: m.text }).turns);
  const withdrawals = norm(visibleFields(m.text))
    .split(/[。!?;\n]/)
    .filter((t) => withdrawn.test(t));
  const lines = turns.flatMap((t) =>
    norm(t.text)
      .split(/[。!?;\n]/)
      .map((text, i) => ({ turn: t.n, statement: i + 1, text: text.trim() })),
  );
  const body = lines.map((t) => t.text).join('。');
  const goals = [title, ...m.goals.map(norm)];
  const actions = m.nodes.flatMap((t) =>
    t.sourceText && ['mn.decision', 'mn.commitment'].includes(t.kind) ? [norm(t.sourceText)] : [],
  );
  const candidates = parties
    .flatMap(({ s, locate }) => {
      if (!locate(body)) return [];
      const rows = lines.filter((t) => locate(t.text));
      if (
        withdrawals.some((text) => locate(text)) ||
        [...goals, ...actions].some((t) => withdrawn.test(t) && locate(t))
      )
        return [];
      const quotes: Quote[] = [];
      for (const { turn, statement, text } of rows) {
        if (text === title || context.test(text)) continue;
        const { name, pos } = locate(text)!;
        const excerpt = text.slice(Math.max(0, pos - 52), pos + name.length + 64);
        const key = compact(excerpt);
        if (
          key.length < name.length + 6 ||
          quotes.some((t) => compact(t.text).includes(key) || key.includes(compact(t.text)))
        )
          continue;
        if (parties.some((p) => p.s !== s && p.locate(excerpt))) continue;
        const support = workTerms(excerpt, name, [...goals, ...actions].join('。')).length;
        quotes.push({ turn, statement, text: excerpt, name, support });
      }
      if (quotes.length < 2) return [];
      // Salience chooses what to inspect. Only an extractive role check may
      // establish a relation, even for a name repeated throughout a transcript.
      const titleHit = !!locate(title);
      const goal = goals.slice(1).some((g) => locate(g));
      const acts = actions.filter((a) => locate(a)).length;
      const score =
        Math.log2(1 + quotes.length) + Number(titleHit) * 2 + Number(goal) + Math.log2(1 + Math.min(3, acts));
      const ordered = quotes.sort(
        (a, b) =>
          b.support - a.support ||
          b.text.length - a.text.length ||
          a.turn - b.turn ||
          a.statement - b.statement,
      );
      const chosen = ordered.slice(0, 4).sort((a, b) => a.turn - b.turn || a.statement - b.statement);
      return [{ s, score, chosen, actions, goals, quotes }];
    })
    .sort((a, b) => b.score - a.score);
  const [leader, rival] = candidates;
  if (
    !leader ||
    leader.s.status !== 'active' ||
    deny.has(m.id + ':' + leader.s.id) ||
    (rival && leader.score - rival.score < 0.5)
  )
    return;
  const data: Case = { 机构: leader.s.name, 原话: leader.chosen.map((q, i) => [i + 1, q.text]) };
  return { leader, data, meeting: m.id, labels };
}

type Trial = NonNullable<ReturnType<typeof select>>;
function accept({ leader, meeting, labels }: Trial, answer: string): SpokenLink | undefined {
  const match = /^([AB])\|([1-4])\|([^|\r\n]{2,16})$/u.exec(answer);
  if (!match) return;
  const chosen = leader.chosen[Number(match[2]) - 1];
  const object = norm(match[3]);
  if (
    !chosen ||
    object.length < 2 ||
    !chosen.text.includes(object) ||
    generic.test(object) ||
    labels.some((l) => object.includes(l.n) || l.n.includes(object))
  )
    return;
  const terms = workTerms(object, chosen.name, chosen.text);
  if (!terms.length) return;
  const supported = (s: string) => terms.some((t) => occurs(s, t));
  const other = leader.quotes.find((t) => t !== chosen && supported(t.text));
  const witness = other ?? leader.quotes.find((t) => t !== chosen)!;
  return {
    meeting,
    scope: leader.s.id,
    turn: chosen.turn,
    statement: chosen.statement,
    otherTurn: witness.turn,
    otherStatement: witness.statement,
    // The model can reverse delivery direction. Keep only evidence of participation.
    corroboratedTerm: !!other || [...leader.actions, ...leader.goals].some(supported),
  };
}

// The judge only sees numbered fragments from one meeting at a time. Other
// meetings, prior decisions about scope, and graph IDs stay out of the prompt.
export async function spokenParties(
  ws: string,
  docs: Entry[],
  scopes: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  judge: Judge,
) {
  const index = spokenDirectory(scopes, protectedNames);
  const trials = docs
    .filter((m) => ws && m.workspace === ws && m.when && m.text.trim())
    .sort((a, b) => a.id.localeCompare(b.id))
    .flatMap((m) => select(m, index, deny) ?? []);
  const answers = trials.length ? await judge(trials.map((t) => t.data)) : [];
  if (answers.length !== trials.length) throw new Error('local speech evidence count mismatch');
  const links = trials.flatMap((t, i) => accept(t, answers[i]) ?? []);
  return {
    links,
    stats: {
      submitted: trials.length,
      abstained: answers.filter((s) => s === '0').length,
      invalid: answers.filter((s) => s !== '0').length - links.length,
      accepted: links.length,
      corroboratedTerm: links.filter((l) => l.corroboratedTerm).length,
    },
  };
}
