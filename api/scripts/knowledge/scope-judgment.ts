import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { BusinessScope, BusinessMeeting } from '../../src/modules/meeting-notes/scope/businessScope.js';
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
function facts(m: BusinessMeeting, scopes: BusinessScope[]) {
  const rows = m.nodes.filter((n) => ['mn.decision', 'mn.commitment', 'mn.question'].includes(n.kind));
  const selected = new Map<string, (typeof rows)[number]>();
  for (const kind of ['mn.decision', 'mn.commitment', 'mn.question']) {
    const limit = kind === 'mn.question' ? 2 : 5;
    const group = rows.filter((n) => n.kind === kind).slice(0, limit);
    for (const n of group) selected.set(norm(n.text), n);
  }
  const transcript = norm(m.text)
    .split(/[。!?;\n]/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 6);
  const focus = norm([m.title, ...m.goals, ...selected.keys()].join(' '));
  const phrases = new Set(focus.match(/[\p{L}]{2}/gu) ?? []);
  let added = 0;
  for (const s of scopes) {
    const key = norm(s.name);
    if (key.length < 2 || s.status !== 'active' || [...selected.keys()].some((t) => t.includes(key)))
      continue;
    const candidates = transcript
      .filter((t) => t.includes(key))
      .map((t) => {
        const pos = t.indexOf(key);
        const text = t.slice(Math.max(0, pos - 35), pos + 60);
        const overlap = [...new Set(text.match(/[\p{L}]{2}/gu) ?? [])].filter((x) => phrases.has(x)).length;
        return { text, overlap };
      })
      .sort((a, b) => b.overlap - a.overlap);
    if (candidates.length) {
      selected.set(candidates[0].text, { key: 'quote', kind: 'quote', text: candidates[0].text });
      if (++added >= 8) break;
    }
  }
  return [...selected.values()];
}
export function makeCase(m: BusinessMeeting, scopes: BusinessScope[]) {
  const rows = facts(m, scopes);
  const people = new Set(rows.map((n) => n.actor).filter(Boolean));
  return {
    分组: scopes.flatMap((s, i) => {
      const key = norm(s.name);
      const matching = rows.flatMap((n, j) => (norm(n.text).includes(key) ? [j + 1] : []));
      return s.status === 'active' && key.length >= 2 && norm(m.text).includes(key) && matching.length
        ? [[i + 1, s.kind === 'project' ? '项目' : '相关方', s.name, matching]]
        : [];
    }),
    议题: m.title.slice(0, 100),
    目标: m.goals.join(' ').slice(0, 180),
    事实: rows.map((n, i) => [
      i + 1,
      n.kind === 'mn.decision'
        ? '决策'
        : n.kind === 'mn.commitment'
          ? '承诺'
          : n.kind === 'quote'
            ? '原话'
            : '问题',
      n.actor ? '人员' + ([...people].indexOf(n.actor) + 1) : '',
      n.text.slice(0, 96),
    ]),
  };
}
export function validate(
  raw: string,
  m: BusinessMeeting,
  scopes: BusinessScope[],
  deny: ReadonlySet<string>,
) {
  if (!/^\d+:\d+,\d+(?: \d+:\d+,\d+){0,2}$/.test(raw)) return [];
  const rows = facts(m, scopes);
  const found = new Set<BusinessScope>();
  for (const part of raw.split(' ')) {
    const [id, a, b] = part.split(/[:,]/).map(Number);
    const scope = scopes[id - 1];
    if (
      !scope ||
      a === b ||
      !rows[a - 1] ||
      !rows[b - 1] ||
      scope.status !== 'active' ||
      deny.has(m.id + ':' + scope.id)
    )
      continue;
    const pair = [rows[a - 1], rows[b - 1]];
    if (!pair.some((r) => r.kind === 'mn.decision' || (r.kind === 'mn.commitment' && r.actor))) continue;
    const key = norm(scope.name);
    if (key.length < 2 || !norm(m.text).includes(key) || !pair.some((n) => norm(n.text).includes(key)))
      continue;
    if (scopes.some((s) => s.id !== scope.id && norm(s.name) === key)) continue;
    if (
      norm([m.text, m.title, ...m.goals, ...pair.map((n) => n.text)].join('\n'))
        .split(/[。!?;\n]/)
        .some((t) => t.includes(key) && /备选|举例|仅提及|不涉及|无关|不参与|不属于|排除/.test(t))
    )
      continue;
    found.add(scope);
  }
  const projects = [...found].filter((s) => s.kind === 'project');
  return [...found].filter((s) => s.kind === 'client' || projects.length === 1).map((s) => s.id);
}
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWX';
export function menu(input: ReturnType<typeof makeCase>) {
  const choices = [];
  for (const [number, kind, name, indices] of input.分组) {
    const ids = indices as number[];
    const left = ids[0];
    const first = input.事实[left - 1];
    const action = (row: (string | number)[]) => row[1] === '决策' || (row[1] === '承诺' && row[2]);
    const tokens = (text: string) => new Set([...text.matchAll(/(?=([\p{L}]{2}))/gu)].map((m) => m[1]));
    const words = tokens(String(first[3]));
    const next = input.事实
      .filter((r) => r !== first && (action(r) || action(first)))
      .map((r) => {
        const common = [...tokens(String(r[3]))].filter((t) => words.has(t)).length;
        return { row: r, score: common + (ids.includes(Number(r[0])) ? 20 : 0) + (action(r) ? 1 : 0) };
      })
      .sort((a, b) => b.score - a.score)[0];
    if (next && choices.length < alphabet.length)
      choices.push({
        key: alphabet[choices.length],
        code: number + ':' + left + ',' + next.row[0],
        kind,
        name,
        proof: [first.slice(1), next.row.slice(1)],
      });
  }
  return choices;
}
export function parseSelection(raw: string, pairs: ReturnType<typeof menu>) {
  if (!/^[A-X](?:[ ,、，]+[A-X]){0,2}$/.test(raw)) return '';
  const codes = raw.split(/[ ,、，]+/).map((key) => pairs.find((p) => p.key === key)?.code);
  return codes.every(Boolean) ? codes.join(' ') : '';
}
export async function judge(
  root: string,
  docs: BusinessMeeting[],
  scopes: BusinessScope[],
  deny: ReadonlySet<string>,
) {
  const inputs = docs.map((m) => {
    const input = makeCase(m, scopes);
    input.分组 = input.分组.filter(([i]) => !deny.has(m.id + ':' + scopes[Number(i) - 1].id));
    return input;
  });
  const menus = inputs.map(menu);
  const needed = menus.flatMap((v, i) => (v.length ? [i] : []));
  const predictions = new Map<number, string>();
  if (!needed.length) return docs.map((m) => ({ id: m.id, proposed: false, accepted: [] as string[] }));
  const output = await localEvidenceJudge(
    root,
    needed.map((i) => ({
      议题: inputs[i].议题,
      目标: inputs[i].目标,
      选项: menus[i].map((p) => [p.key, p.kind, p.name, p.proof]),
    })),
  );
  needed.forEach((i, j) => predictions.set(i, parseSelection(output[j], menus[i])));
  return docs.map((m, i) => ({
    id: m.id,
    proposed: /^\d+:/.test(predictions.get(i) ?? ''),
    accepted: validate(predictions.get(i) ?? '', m, scopes, deny),
  }));
}

// Valid references mean that two numbered sources exist. They do not establish the model's conclusion.
export function summarizeJudgments(
  rows: Awaited<ReturnType<typeof judge>>,
  scopes: BusinessScope[],
  refs: { meetingId: string; scopeId: string; kind: string }[],
) {
  const counts = {
    total: rows.length,
    proposed: 0,
    verifiedReferences: 0,
    projectHit: 0,
    projectConflict: 0,
    projectUnknown: 0,
    clientHit: 0,
    clientOther: 0,
    clientUnknown: 0,
  };
  for (const row of rows) {
    if (row.proposed) counts.proposed++;
    if (row.accepted.length) counts.verifiedReferences++;
    for (const kind of ['project', 'client']) {
      const selected = row.accepted.filter((id) => scopes.some((s) => s.id === id && s.kind === kind));
      if (!selected.length) continue;
      const actual = refs.filter((t) => t.meetingId === row.id && t.kind === kind);
      if (!actual.length) counts[kind === 'project' ? 'projectUnknown' : 'clientUnknown']++;
      else if (actual.some((t) => selected.includes(t.scopeId)))
        counts[kind === 'project' ? 'projectHit' : 'clientHit']++;
      else counts[kind === 'project' ? 'projectConflict' : 'clientOther']++;
    }
  }
  return counts;
}

export async function localEvidenceJudge(
  root: string,
  cases: unknown[],
  role: boolean | 'activity-review' | 'participation' | 'memory-prediction' | 'memory-budget' | 'memory-note' | 'memory-link' | 'correction' | 'party-role' | 'delivery' | 'speech' | 'brief' | 'attribution' | 'pair' | 'doubt' | 'commission' | 'verify-role' | 'client' | 'advance' | 'objective' | 'milestone' | 'criterion' | 'criterion-quote' | 'action-scope' | 'scope-witness' | 'form-project' | 'name-project' | 'dialogue' | 'check-dialogue' | 'directory' | 'directory-name' = false,
) {
  if (!cases.length) return [];
  return new Promise<string[]>((resolve, reject) => {
    const proc = spawn(
      join(root, 'venv/bin/python'),
      [
        '-I',
        join(process.cwd(), 'scripts/knowledge/local-judge.py'),
        root,
        ...(role ? [role === true ? '--role' : '--' + role] : []),
      ],
      {
        stdio: ['pipe', 'pipe', 'ignore'],
        timeout: 1800000,
        env: { PATH: '/usr/bin:/bin', HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' },
      },
    );
    const fail = () => reject(new Error('offline evaluation failed'));
    let buf = '';
    proc.stdout.setEncoding('utf8').on('data', (s) => {
      buf += s;
    });
    proc.on('error', fail);
    proc.stdin.on('error', fail);
    proc.on('close', (code) => {
      if (code !== 0) return fail();
      try {
        const rows = JSON.parse(buf);
        if (!Array.isArray(rows) || rows.length !== cases.length || rows.some((r) => typeof r !== 'string'))
          return fail();
        resolve(rows);
      } catch {
        fail();
      }
    });
    proc.stdin.end(JSON.stringify(cases));
  });
}
