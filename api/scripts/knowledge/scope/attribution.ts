import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { spokenDirectory } from '../../../src/modules/meeting-notes/scope/spokenParties.js';
import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';

type Doc = BusinessMeeting & { workspace: string; candidates: string[] };
export type Ballot = { 选项: [string, string, string][]; 目标?: string; 证据: [number, string][] };
export type Verdict = {
  meeting: string;
  action?: string;
  raw?: string;
  both?: string;
  named?: string;
  grounded?: string;
  paired?: string;
  linked?: string;
  direct?: string;
  key?: string;
  statement?: number;
};
type Line = { text: string; key?: string; index: number };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const invalid = /不参与|不属于|不涉及|不归属|排除在外|不再合作|不再参与|无关|未入选/;
const example = /例如|比如|举例|备选|参照|参考|借鉴|类比|仅提及|取经|模仿/;
type Party = ReturnType<typeof spokenDirectory>['parties'][number];

// Preserve original statement positions across retrieval, verification and audit.
export function stageStatements(d: Pick<BusinessMeeting, 'title' | 'text'>) {
  return buildStage0({ content: d.text.replace(/<!--[\s\S]*?-->/g, '') })
    .turns.flatMap((t) =>
      norm(t.text)
        .split(/[。!?;\n]/)
        .map(norm),
    )
    .filter((t) => t && t !== norm(d.title));
}

function prepare(d: Doc, directory: Party[], deny: ReadonlySet<string>) {
  const focus = [d.title, ...d.goals].map(norm).filter(Boolean).join('。');
  const actions = d.nodes.flatMap((n, index) =>
    n.key && n.sourceText && ['mn.decision', 'mn.commitment'].includes(n.kind)
      ? [{ key: n.key, text: norm(n.sourceText), index }]
      : [],
  );
  const speech = stageStatements(d).map((text, index) => ({ text, index }));
  const negative = [focus, ...actions.map((l) => l.text), ...speech.map((l) => l.text)].filter((t) =>
    invalid.test(t),
  );
  const parties = directory
    .filter(
      (p) =>
        d.candidates.includes(p.s.id) &&
        p.s.status === 'active' &&
        !deny.has(d.id + ':' + p.s.id) &&
        !negative.some(p.locate),
    )
    .sort((a, b) => a.s.id.localeCompare(b.s.id));
  if (!parties.length) return;
  function ballot(lines: Line[], raw: boolean) {
    const order = raw ? [...parties].reverse() : parties;
    const seen = new Set<string>();
    const selected = lines
      .flatMap((l) => {
        if (!l.text || seen.has(l.text)) return [];
        seen.add(l.text);
        const match = parties.map((p) => p.locate(l.text)).find(Boolean);
        const start = Math.max(0, (match?.pos ?? 0) - 32);
        return [{ ...l, text: l.text.slice(start, start + 90), named: !!match }];
      })
      .sort((a, b) => Number(b.named) - Number(a.named) || a.index - b.index)
      .slice(0, 5)
      .sort((a, b) => a.index - b.index);
    const input: Ballot = {
      选项: order.map(({ s }, i) => [
        String.fromCharCode(65 + i),
        s.kind === 'client' ? '机构' : '项目',
        s.name.slice(0, 60),
      ]),
      ...(!raw ? { 目标: focus.slice(0, 110) } : {}),
      证据: selected.map((l, i) => [i + 1, l.text]),
    };
    const parse = (result: string) => {
      if (!/^[A-Z][1-5]$/.test(result)) return;
      const p = order[result.charCodeAt(0) - 65],
        line = selected[Number(result[1]) - 1];
      if (p && line) return { p, line };
    };
    return { input, parse };
  }
  return {
    id: d.id,
    parties,
    actions,
    speech,
    stage: () => ballot(actions, false),
    transcript: () => ballot(speech, true),
  };
}

// Candidate identities and source references stay in the caller. The two requests
// share no evidence or scores and each answer must cite its own numbered source.
export async function judgeAttribution(
  ws: string,
  docs: Doc[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  judge: (x: Ballot[]) => Promise<string[]>,
): Promise<Verdict[]> {
  const directory = (['project', 'client'] as const).flatMap(
    (k) => spokenDirectory(catalog, protectedNames, k).parties,
  );
  const cases = docs
    .filter((d) => ws && d.workspace === ws && d.when && d.text.trim())
    .flatMap((d) => prepare(d, directory, deny) ?? [])
    .filter((c) => c.parties.length <= 26)
    .map((c) => ({ id: c.id, stage: c.stage(), transcript: c.transcript() }));
  const panels = cases.flatMap((c) => [c.stage, c.transcript]).filter((b) => b.input.证据.length);
  if (!panels.length) return [];
  const results = await judge(panels.map((b) => b.input));
  if (results.length !== panels.length) return [];
  const votes = new Map(panels.map((b, i) => [b, b.parse(results[i])]));
  return cases.map((c) => {
    const a = votes.get(c.stage),
      b = votes.get(c.transcript);
    const result: Verdict = { meeting: c.id, action: a?.p.s.id, raw: b?.p.s.id };
    if (!a || !b || a.p !== b.p) return result;
    result.both = a.p.s.id;
    const x = a.line.text,
      y = b.line.text;
    const m = a.p.locate(x),
      n = b.p.locate(y);
    if (
      !m ||
      !n ||
      x === y ||
      [x, y].some((t) => example.test(t) || invalid.test(t)) ||
      directory.some((p) => p !== a.p && (p.locate(x) || p.locate(y)))
    )
      return result;
    result.named = result.both;
    const words = workTerms(x, m.name, y.replaceAll(n.name, ' ')).filter(
      (t) => !norm(a.p.s.name).includes(t),
    );
    if (words.length >= 2 && new Set(words.join('')).size >= 4) {
      result.grounded = result.both;
      result.key = a.line.key;
      result.statement = b.line.index;
    }
    return result;
  });
}

function maskSubject(text: string, p: Party) {
  const names = [p.s.name, ...(p.s.aliases ?? [])]
    .map(norm)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  return names.reduce((value, name) => value.replaceAll(name, '甲方'), text);
}

type EvidencePair = { 类型: string; 行动: string; 原话: string };
export function evidencePairs(
  ws: string,
  docs: Doc[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
) {
  const directory = (['project', 'client'] as const).flatMap(
    (k) => spokenDirectory(catalog, protectedNames, k).parties,
  );
  return docs
    .filter((d) => ws && d.workspace === ws && d.when && d.text.trim())
    .flatMap((d) => {
      const entry = prepare(d, directory, deny);
      if (!entry || !entry.actions.length) return [];
      const usable = (text: string) => !invalid.test(text) && !example.test(text);
      const actions = entry.actions
        .filter((a) => usable(a.text))
        .map((a) => ({ ...a, parties: directory.filter((p) => p.locate(a.text)) }));
      return entry.parties.flatMap((p) => {
        const named = entry.speech.flatMap((l) => {
          const match = p.locate(l.text);
          if (!match || !usable(l.text) || directory.some((o) => o !== p && o.locate(l.text))) return [];
          const start = Math.max(0, match.pos - 55);
          const text = l.text.slice(start, start + 155);
          if (!text.includes(match.name)) return [];
          return [{ ...l, masked: maskSubject(text, p) }];
        });
        if (!named.length) return [];
        const choices = actions.flatMap((a) => {
          if (a.parties.some((o) => o !== p)) return [];
          const m = p.locate(a.text);
          const start = Math.max(0, (m?.pos ?? 0) - 55);
          const text = a.text.slice(start, start + 155);
          if (m && !text.includes(m.name)) return [];
          const masked = m ? maskSubject(text, p) : text;
          const terms = workTerms(masked, '甲方', masked).filter((w) => !norm(p.s.name).includes(w));
          return named.flatMap((l) => {
            if (masked === l.masked) return [];
            const common = terms.filter((w) => l.masked.includes(w));
            const linked = common.length >= 2 && new Set(common.join('')).size >= 4;
            if (!m && (!linked || p.s.kind !== 'client')) return [];
            const input = { 类型: p.s.kind === 'client' ? '机构' : '项目', 行动: masked, 原话: l.masked };
            return [
              {
                input,
                meeting: d.id,
                scope: p.s.id,
                key: a.key,
                statement: l.index,
                linked,
                direct: !!m,
                score: common.length + Number(!!m) * 2,
              },
            ];
          });
        });
        return choices.sort((a, b) => b.score - a.score).slice(0, 1);
      });
    });
}

// Compare actual work without showing the candidate list or its ordering.
// A single named utterance can complete an omitted subject, never replace a
// different named actor. The judgment cannot nominate an additional party.
export async function verifyPairs(
  ws: string,
  docs: Doc[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  protectedNames: string[],
  judge: (x: EvidencePair[]) => Promise<string[]>,
  check: (x: string[]) => Promise<string[]>,
): Promise<Verdict[]> {
  const pairs = evidencePairs(ws, docs, catalog, deny, protectedNames);
  if (!pairs.length) return [];
  const votes = await judge(pairs.map((p) => p.input));
  if (votes.length !== pairs.length) return [];
  const possible = pairs.filter((_, i) => votes[i] === 'Y');
  if (!possible.length) return [];
  const materials = possible.flatMap((p) => [p.input.行动, p.input.原话]);
  const audit = await check(materials);
  if (audit.length !== materials.length) return [];
  const accepted = possible.filter((_, i) => audit[2 * i] === 'Y' && audit[2 * i + 1] === 'Y');
  return accepted.flatMap((p) => {
    if (accepted.some((x) => x !== p && x.meeting === p.meeting)) return [];
    return [
      {
        meeting: p.meeting,
        paired: p.scope,
        linked: p.linked ? p.scope : undefined,
        direct: p.linked && p.direct ? p.scope : undefined,
        key: p.key,
        statement: p.statement,
      },
    ];
  });
}
