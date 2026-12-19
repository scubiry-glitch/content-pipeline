import { createHash } from 'node:crypto';
import { freezeStack, type Proposal } from '../../scripts/knowledge/meeting-stack.js';

type Base = Parameters<typeof freezeStack>[0];
type Doc = Base['docs'][number] & {
  title: string;
  goals?: string[];
  decisionSummary?: string;
  text: string;
  nodes: { originalAction?: boolean; quote?: string; sourceText?: string }[];
};
type Input = Omit<Base, 'docs'> & { docs: Doc[]; baseline: Record<'first' | 'back', Proposal[]> };
type ModelCase = { 背景?: string; 目录: string[]; 主题: string; 本场证据: string[] };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
function excerpts(d: Doc) {
  const body = norm(d.text);
  const quotes = [
    ...new Set(
      d.nodes.flatMap((n) =>
        n.originalAction && n.sourceText && n.quote && norm(n.quote) && body.includes(norm(n.quote))
          ? [n.quote.trim()]
          : [],
      ),
    ),
  ];
  // Sample across the meeting, independently of the directory and historical labels.
  const rows = quotes.length ? quotes : (d.text.match(/[\s\S]{1,100}/gu) ?? []);
  const n = Math.min(6, rows.length);
  const evidence = Array.from({ length: n }, (_, i) =>
    rows[Math.round((i * (rows.length - 1)) / Math.max(n - 1, 1))].trim().slice(0, 100),
  ).filter(Boolean);
  return { evidence, staged: quotes.length > 0 };
}
type Menu = Input['catalog'];
function present(menu: Menu, d: Doc, evidence: string[], byName = false): ModelCase {
  return {
    目录: menu.map((s, i) =>
      [...(byName ? [] : [i + 1]), s.kind === 'project' ? '项目' : '相关方', s.name].join(' '),
    ),
    主题: d.title.slice(0, 100),
    本场证据: evidence.map((t, i) => [i + 1, t].join(' ')),
  };
}
function cited(answer: string, menu: Menu, evidence: string[], byName = false) {
  if (byName) {
    const named = /^([^|\n]+)\|([1-9]\d*)$/.exec(answer);
    if (!named || !evidence[Number(named[2]) - 1]) return;
    const matches = menu.filter((s) => s.name === named[1]);
    return matches.length === 1 ? matches[0] : undefined;
  }
  const parsed = /^([1-9]\d*):([1-9]\d*)$/.exec(answer);
  return parsed && evidence[Number(parsed[2]) - 1] ? menu[Number(parsed[1]) - 1] : undefined;
}
function modelBatch(infer: (cases: ModelCase[]) => Promise<string[]>) {
  const prompts: ModelCase[] = [];
  const lookup = new Map<string, number>();
  return {
    add(prompt: ModelCase) {
      if (!prompt.目录.length || !prompt.本场证据.length) return;
      const key = JSON.stringify(prompt);
      if (!lookup.has(key)) lookup.set(key, prompts.push(prompt) - 1);
      return lookup.get(key);
    },
    async run() {
      const answers = prompts.length ? await infer(prompts) : [];
      if (answers.length !== prompts.length) throw Error('model batch mismatch');
      return answers;
    },
  };
}
export async function directoryStudy(input: Input, infer: (cases: ModelCase[]) => Promise<string[]>) {
  const { active } = freezeStack(input, [], false);
  const catalog = [...active.values()].sort((a, b) => a.id.localeCompare(b.id));
  const docs = input.docs.filter((d) => d.workspace === input.workspace).map((d) => ({ d, ...excerpts(d) }));
  const batch = modelBatch(infer);
  function prepare(first: boolean) {
    return docs.map(({ d, evidence, staged }) => {
      const menu = catalog.filter((s) => !first || !!(d.when && s.createdAt && s.createdAt < d.when));
      const prompt = present(menu, d, evidence);
      return { d, menu, staged, evidence, index: batch.add(prompt) };
    });
  }
  const first = prepare(true),
    back = prepare(false);
  const answers = await batch.run();
  function report(cases: typeof first, mode: 'first' | 'back') {
    const { kept, score } = freezeStack(
      input,
      [{ name: 'base', rows: input.baseline[mode] }],
      mode === 'first',
    );
    const model: typeof kept = new Map(),
      implicit: typeof kept = new Map(),
      added: typeof kept = new Map();
    const stats = {
      total: cases.length,
      staged: 0,
      emptyDirectory: 0,
      asked: 0,
      abstain: 0,
      invalid: 0,
      veto: 0,
    };
    for (const { d, evidence, index, staged, menu } of cases) {
      if (!menu.length) stats.emptyDirectory++;
      if (index === undefined) continue;
      stats.asked++;
      if (staged) stats.staged++;
      const answer = answers[index].trim();
      if (answer === '0') {
        stats.abstain++;
        continue;
      }
      const choice = cited(answer, menu, evidence);
      if (!choice) {
        stats.invalid++;
        continue;
      }
      if (input.deny.has(d.id + ':' + choice.id)) {
        stats.veto++;
        continue;
      }
      const pick = [{ kind: choice.kind, id: choice.id, novel: false }];
      model.set(d.id, pick);
      if (!norm(d.text).includes(norm(choice.name))) implicit.set(d.id, pick);
      if (!kept.has(d.id)) added.set(d.id, pick);
    }
    return {
      ...stats,
      baseline: score(kept),
      model: score(model),
      implicit: score(implicit),
      added: score(added),
      combined: score(new Map([...kept, ...added])),
    };
  }
  return { inferences: answers.length, first: report(first, 'first'), back: report(back, 'back') };
}

// Small, label-independent paired check. Only backfill can use current summaries.
export async function directoryCheck(
  input: Input,
  infer: (cases: ModelCase[]) => Promise<string[]>,
  byName = false,
) {
  const { active, score } = freezeStack(input, [], false);
  const catalog = [...active.values()].sort((a, b) => a.id.localeCompare(b.id));
  const reversed = [...catalog].reverse();
  const seen = new Set<string>();
  const sample = input.docs
    .filter((d) => d.workspace === input.workspace)
    .map((d) => ({ d, rank: createHash('sha256').update(d.id).digest('hex') }))
    .sort((a, b) => a.rank.localeCompare(b.rank))
    .flatMap(({ d }) => {
      const f = d.family || d.id;
      if (seen.has(f)) return [];
      seen.add(f);
      const context = [...(d.goals ?? []), d.decisionSummary].filter(Boolean).join(' ').trim().slice(0, 240);
      return [{ d, context, ...excerpts(d) }];
    })
    .slice(0, 10);
  const batch = modelBatch(infer);
  const cases = sample.map(({ d, context, evidence }) => {
    const ids = [catalog, reversed, catalog].map((menu, i) => {
      const prompt = present(menu, d, evidence, byName);
      if (i === 2 && context) prompt.背景 = context;
      return batch.add(prompt);
    });
    return { d, evidence, ids };
  });
  const answers = await batch.run();
  type Votes = ReturnType<typeof freezeStack>['kept'];
  const [base, order, context] = [catalog, reversed, catalog].map((menu, i) => {
    const votes: Votes = new Map();
    for (const { d, evidence, ids } of cases) {
      const idx = ids[i];
      if (idx === undefined) continue;
      const choice = cited(answers[idx].trim(), menu, evidence, byName);
      if (choice && !input.deny.has(d.id + ':' + choice.id))
        votes.set(d.id, [{ id: choice.id, kind: choice.kind, novel: false }]);
    }
    return votes;
  });
  const same = (a: Votes, b: Votes) => new Map([...a].filter(([id, [p]]) => b.get(id)?.[0].id === p.id));
  function compare(other: Votes) {
    const shared = same(base, other);
    const paired = [...base.keys()].filter((id) => other.has(id)).length;
    return {
      model: score(other),
      same: score(shared),
      changed: paired - shared.size,
      lost: base.size - paired,
      gained: other.size - paired,
    };
  }
  return {
    size: sample.length,
    contextProvided: sample.filter((t) => t.context).length,
    base: score(base),
    order: compare(order),
    context: compare(context),
    stable: score(same(same(base, order), context)),
  };
}
