import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { spokenDirectory } from '../../../src/modules/meeting-notes/scope/spokenParties.js';
import { stageStatements } from './attribution.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Doc = BusinessMeeting & { workspace: string };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const withdraw = /不再参与|不参与|不属于|不涉及|终止合作|无关|未入选|改由|已退出|不再负责|已取消/;
const context = /举例|比如|例如|参考|借鉴|备选|是否|尚未决定|仅提及|未确定/;
export function clientTree(catalog: BusinessScope[], parents: ReadonlyMap<string, string>) {
  const live = catalog.filter((s) => s.kind === 'client' && s.status === 'active');
  const active = new Set(live.map((s) => s.id));
  const paths = new Map<string, string[]>();
  for (const s of live) {
    const path: string[] = [];
    let id: string | undefined = s.id;
    while (id && active.has(id) && !path.includes(id)) {
      path.push(id);
      id = parents.get(id);
    }
    if (id === undefined) paths.set(s.id, path);
  }
  const categories = new Set(
    live
      .filter(
        (s) =>
          paths.has(s.id) &&
          !spokenDirectory([s], []).parties.length &&
          live.some((c) => paths.has(c.id) && parents.get(c.id) === s.id),
      )
      .map((s) => s.id),
  );
  return { paths, categories };
}
type Tree = ReturnType<typeof clientTree>;
export function compareClient(tree: Tree, choice: string, actual: string[]) {
  if (!actual.length) return 'unknown';
  const path = tree.paths.get(choice);
  if (!path) return 'invalid';
  if (actual.includes(choice)) return 'hit';
  const others = actual.flatMap((id) => (tree.paths.has(id) ? [tree.paths.get(id)!] : []));
  if (others.some((p) => path.includes(p[0]))) return 'moreSpecific';
  if (others.some((p) => p.includes(choice))) return 'broader';
  if (others.some((p) => p.at(-1) === path.at(-1))) return 'sibling';
  return others.length === actual.length ? 'outside' : 'invalid';
}

type Case = { 目标: string; 层级: string; 行动: string; 原话: string };
type Proof = { key: string; statement: number; direct: boolean; terms: string[] };
type Match = {
  meeting: string;
  scope: string;
  category: boolean;
  focused: boolean;
  proofs: Proof[];
  supported: boolean;
};
export type Clients = { tree: Tree; rows: Match[]; cases: number };
export async function classifyClients(
  ws: string,
  docs: Doc[],
  catalog: BusinessScope[],
  parents: ReadonlyMap<string, string>,
  deny: ReadonlySet<string>,
  protectedNames: string[],
  judge: (xs: Case[]) => Promise<string[]>,
): Promise<Clients> {
  const tree = clientTree(catalog, parents);
  const directory = spokenDirectory(catalog, protectedNames);
  const protectedSet = new Set(protectedNames.map(norm));
  const concrete = directory.parties.filter((p) => tree.paths.has(p.s.id));
  // Category evidence is only a diagnostic. Never promote a blocked or
  // ambiguous child by reinterpreting part of its name as the parent.
  const groups = catalog.flatMap((s) => {
    const name = norm(s.name);
    if (
      !tree.categories.has(s.id) ||
      name.length < 2 ||
      protectedSet.has(name) ||
      directory.labels.some((l) => l.s.id !== s.id && l.n === name)
    )
      return [];
    const nested = [...directory.labels.map((l) => l.n), ...protectedSet].filter(
      (n) => n !== name && n.includes(name),
    );
    const locate = (text: string) => {
      const pos = nested.reduce((v, n) => v.replaceAll(n, ' '.repeat(n.length)), text).indexOf(name);
      if (pos >= 0) return { name, pos };
    };
    return [{ s, locate }];
  });
  const strip = (text: string) => directory.labels.reduce((v, l) => v.replaceAll(l.n, ' '), text);
  const rows: Match[] = [];
  const cases: Case[] = [];
  const pending: { row: Match; proof: Proof }[] = [];
  for (const m of docs) {
    if (!ws || m.workspace !== ws || !m.when || !m.text.trim()) continue;
    const speech = stageStatements(m);
    const actions = m.nodes.flatMap((n) =>
      n.key && n.sourceText && ['mn.decision', 'mn.commitment'].includes(n.kind)
        ? [{ key: n.key, text: norm(n.sourceText) }]
        : [],
    );
    if (!actions.length) continue;
    const focus = [m.title, ...m.goals].map(norm);
    const all = [...focus, ...speech, ...actions.map((t) => t.text)];
    const body = all.join('。');
    for (const { s, locate } of [...concrete, ...groups]) {
      if (
        tree.paths.get(s.id)!.some((id) => deny.has(m.id + ':' + id)) ||
        !locate(body) ||
        all.some((t) => withdraw.test(t) && locate(t))
      )
        continue;
      const category = tree.categories.has(s.id);
      if (
        category &&
        directory.labels.some(
          (l) => l.s.id !== s.id && tree.paths.get(l.s.id)?.includes(s.id) && body.includes(l.n),
        )
      )
        continue;
      const competing = (text: string) => concrete.some((p) => p.s.id !== s.id && p.locate(text));
      const focused = focus.some((t) => locate(t) && !context.test(t) && !competing(t));
      const options = speech
        .flatMap((v, statement) => {
          const match = locate(v);
          if (!match || context.test(v) || competing(v)) return [];
          const text = v.slice(Math.max(0, match.pos - 80), match.pos + match.name.length + 90);
          const witness = strip(text);
          return actions.flatMap((a) => {
            if (a.text.length > 260 || context.test(a.text) || withdraw.test(a.text) || competing(a.text))
              return [];
            const direct = !!locate(a.text);
            if (!direct && !focused) return [];
            const terms = workTerms(strip(a.text), '_', witness);
            if (!terms.some((w) => w.length >= 3) && terms.length < 2) return [];
            const evidence = {
              目标: match.name,
              层级: category ? '业务类别' : '具体机构',
              行动: a.text,
              原话: text,
            };
            return [{ evidence, proof: { key: a.key, statement, terms, direct } }];
          });
        })
        .sort(
          (a, b) =>
            Number(b.proof.direct) - Number(a.proof.direct) || b.proof.terms.length - a.proof.terms.length,
        );
      if (!options.length) continue;
      const row: Match = { meeting: m.id, scope: s.id, category, focused, proofs: [], supported: false };
      rows.push(row);
      const seen = new Set<string>(),
        used = new Set<string>();
      for (const { evidence, proof } of options) {
        if (seen.has(evidence.原话) || used.has(evidence.行动)) continue;
        seen.add(evidence.原话);
        used.add(evidence.行动);
        cases.push(evidence);
        pending.push({ row, proof });
        if (seen.size === 3) break;
      }
    }
  }
  const answers = cases.length ? await judge(cases) : [];
  if (answers.length !== cases.length) throw Error('client evidence count');
  pending.forEach(({ row, proof }, i) => {
    if (answers[i] === 'Y') row.proofs.push(proof);
  });
  for (const r of rows)
    r.supported = r.proofs.some(
      (p) => p.direct && (r.focused || r.proofs.some((o) => o.key !== p.key && o.statement !== p.statement)),
    );
  return { tree, rows, cases: cases.length };
}
