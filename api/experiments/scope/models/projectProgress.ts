import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { stageStatements } from '../../../scripts/knowledge/scope/attribution.js';
import { spokenDirectory } from '../../../src/modules/meeting-notes/scope/spokenParties.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Document = BusinessMeeting & { workspace: string };
type Project = BusinessScope & { createdAt?: string };
type Judge = (xs: unknown[], mode: 'advance' | 'objective') => Promise<string[]>;
type Proof = { key: string; statement: number; direct: boolean; canonical: boolean; terms: string[] };
export type Progress = {
  meeting: string;
  scope: string;
  existing: boolean;
  canonical: boolean;
  focused: boolean;
  explicit: boolean;
  namedAction: boolean;
  options: number;
  advances: number;
  proofs: Proof[];
};
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const background = /参考|例如|举例|比如|类比|借鉴|仅提及|备选|模仿/;
const withdrawn = /不涉及|不属于|不再推进|不归属|未入选|无关|已经取消|不再参与|排除在外/;

// Each decision must point back to an actual statement about this project.
// The first judge sees no project dossier; the second checks the full identity.
export async function projectProgress(
  ws: string,
  docs: Document[],
  catalog: Project[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  judge: Judge,
) {
  const { parties, labels } = spokenDirectory(catalog, protectedNames, 'project');
  const dates = new Map(catalog.map((s) => [s.id, s.createdAt]));
  const strip = (t: string) => labels.reduce((v, l) => v.replaceAll(l.n, ' '), t);
  const rows: Progress[] = [];
  const pending: {
    row: Progress;
    proof: Proof;
    action: string;
    quote: string;
    project: string;
    alias: string;
    goal: string;
    description: string;
  }[] = [];
  for (const d of docs) {
    if (!ws || d.workspace !== ws || !d.when || !d.text.trim()) continue;
    const speech = stageStatements(d);
    const focus = [d.title, ...d.goals].map(norm).filter(Boolean);
    const actions = d.nodes.flatMap((n) =>
      n.key && n.sourceText?.trim() && ['mn.decision', 'mn.commitment'].includes(n.kind)
        ? [{ key: n.key, text: norm(n.sourceText) }]
        : [],
    );
    const active = parties.filter((p) => p.s.status === 'active' && speech.some(p.locate));
    for (const { s, locate } of active) {
      if (deny.has(d.id + ':' + s.id)) continue;
      const name = norm(s.name);
      const statements = speech.flatMap((text, statement) => {
        const m = locate(text);
        return m ? [{ text, statement, ...m }] : [];
      });
      const all = [...focus, ...actions.map((a) => a.text), ...statements.map((t) => t.text)];
      if (all.some((t) => withdrawn.test(t) && locate(t))) continue;
      const other = (t: string) => parties.some((p) => p.s.id !== s.id && p.locate(t));
      const central = focus.filter((t) => !other(t) && !background.test(t) && locate(t));
      const date = dates.get(s.id);
      const row: Progress = {
        meeting: d.id,
        scope: s.id,
        existing: !!date && date < d.when,
        canonical: statements.some((t) => t.name === name),
        focused: central.length > 0,
        explicit: central.some((t) => locate(t)?.name === name),
        namedAction: actions.some((a) => locate(a.text)),
        options: 0,
        advances: 0,
        proofs: [],
      };
      rows.push(row);
      const pairs = statements
        .flatMap((t) => {
          if (other(t.text) || background.test(t.text)) return [];
          const quote = t.text.slice(Math.max(0, t.pos - 76), t.pos + t.name.length + 96);
          const raw = strip(quote);
          return actions.flatMap((a) => {
            if (a.text.length > 230 || other(a.text) || background.test(a.text) || withdrawn.test(a.text))
              return [];
            const hit = locate(a.text);
            const terms = workTerms(strip(a.text), '_', raw);
            if (!terms.length || (!hit && terms.length < 2 && !terms.some((w) => w.length >= 3))) return [];
            const proof = {
              key: a.key,
              statement: t.statement,
              terms,
              direct: !!hit,
              canonical: t.name === name || hit?.name === name,
            };
            return [
              {
                row,
                proof,
                action: a.text,
                quote,
                project: s.name,
                alias: t.name,
                goal: focus.join('。').slice(0, 160),
                description: s.description?.trim().slice(0, 160) ?? '',
              },
            ];
          });
        })
        .sort(
          (a, b) =>
            Number(b.proof.direct) - Number(a.proof.direct) ||
            b.proof.terms.length - a.proof.terms.length ||
            a.proof.statement - b.proof.statement ||
            a.action.localeCompare(b.action),
        );
      const seen = new Set<string>(),
        used = new Set<string>();
      for (const p of pairs) {
        if (seen.has(p.quote) || used.has(p.action)) continue;
        pending.push(p);
        seen.add(p.quote);
        used.add(p.action);
        if (++row.options === 3) break;
      }
    }
  }
  if (!pending.length) return rows;
  const verdicts = await judge(
    pending.map((p) => ({ 原话: p.quote, 行动: p.action })),
    'advance',
  );
  if (verdicts.length !== pending.length) throw Error('advance count');
  const accepted = pending.filter((p, i) => verdicts[i] === 'Y');
  if (!accepted.length) return rows;
  const decisions = await judge(
    accepted.map((p) => ({
      项目全名: p.project,
      说明: p.description,
      本场目标: p.goal,
      称呼: p.alias,
      工作: p.action,
      发言: p.quote,
    })),
    'objective',
  );
  if (decisions.length !== accepted.length) throw Error('objective count');
  accepted.forEach((p, i) => {
    p.row.advances++;
    if (decisions[i] === 'Y') p.row.proofs.push(p.proof);
  });
  return rows;
}

export function selectProgress(
  rows: Progress[],
  first: boolean,
  mode: 'strict' | 'direct' | 'any' | 'focus' | 'dual' = 'strict',
) {
  const eligible = rows.filter((r) => (!first || r.existing) && r.proofs.length);
  const candidates = eligible.filter((r) => {
    if (mode === 'any') return true;
    if (mode === 'focus') return r.focused;
    const direct = r.proofs.filter((p) => p.direct);
    if (mode === 'direct') return !!direct.length;
    const independent = direct.some((p) =>
      r.proofs.some(
        (q) => p.key !== q.key && p.statement !== q.statement && !p.terms.some((t) => q.terms.includes(t)),
      ),
    );
    if (mode === 'dual') return independent;
    return (r.explicit || direct.some((p) => p.canonical)) && !!direct.length && (r.focused || independent);
  });
  return candidates
    .filter((r) => !eligible.some((t) => t.meeting === r.meeting && t.scope !== r.scope))
    .map(({ meeting, scope }) => ({ meeting, scope }));
}
