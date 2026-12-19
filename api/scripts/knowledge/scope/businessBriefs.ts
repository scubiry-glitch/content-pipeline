import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import type { BusinessMeeting, BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';
import { workTerms } from '../../../src/modules/meeting-notes/scope/workProfiles.js';
import { discoveredGroupId, type SubjectClaim } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';

type Doc = BusinessMeeting & { workspace: string };
type Case = { 标题: string; 目标: string[]; 决策: string[]; 承诺: string[]; 原话: string[] };
type Brief = {
  doc: Doc;
  work?: string;
  delivery?: string;
  party?: string;
  project?: string;
  terms: string[];
  raw: string;
  lines: string[];
  actions: { key: string; text: string }[];
};
const norm = (s: string) => s.normalize('NFKC').toLowerCase().trim();
const generic =
  /^(公司|集团|相关方|机构|部门|单位|合作方|客户|合作|项目|工作|内容|会议|我们|团队|平台|方案|产品|服务|对方|我方|甲方|乙方|其他|问题|无|未知|没有|未提及|无明确项目|无明确机构)$/;
const veto = /仅提及|举例|比如|例如|备选|不参与|不涉及|无关|不属于|未入选|不再合作|参考|借鉴/;

function prepare(doc: Doc) {
  const actions = doc.nodes.flatMap((n) =>
    n.key && n.sourceText && ['mn.decision', 'mn.commitment'].includes(n.kind)
      ? [{ key: n.key, text: norm(n.sourceText), kind: n.kind }]
      : [],
  );
  const stream = (kind: string) =>
    [...new Set(actions.filter((a) => a.kind === kind).map((a) => a.text.slice(0, 65)))].slice(0, 4);
  const lines = [
    ...new Set(
      buildStage0({ content: doc.text.replace(/<!--[\s\S]*?-->/g, '') })
        .turns.flatMap((t) =>
          norm(t.text)
            .split(/[。!?;\n]/)
            .map(norm),
        )
        .filter((t) => t.length >= 5 && t !== norm(doc.title)),
    ),
  ];
  const raw = lines.join('。');
  const target = [...doc.goals, ...actions.map((a) => a.text)].join('。');
  const terms = workTerms(norm(target), '_', raw).filter((t) => !/^\d+$/.test(t));
  const snippets: string[] = [];
  // Sample distinct parts of the discussion even if the meeting has no Stage result.
  const stride = Math.max(1, Math.ceil(lines.length / 5));
  for (let i = 0; i < lines.length; i += stride) {
    const candidates = lines.slice(i, i + stride).flatMap((t) => {
      if (t.length < 10) return [];
      const chunks = t.match(/.{1,110}/gu) ?? [];
      return chunks
        .filter((s) => s.length > 9)
        .map((s) => ({
          s,
          weight: terms.filter((t) => s.includes(t)).length + Math.min(85, s.length) / 100,
        }));
    });
    const best = candidates.sort((a, b) => b.weight - a.weight)[0];
    if (best) snippets.push(best.s);
  }
  const input: Case = {
    标题: doc.title.slice(0, 64),
    目标: doc.goals.map((t) => t.slice(0, 125)).slice(0, 2),
    决策: stream('mn.decision'),
    承诺: stream('mn.commitment'),
    原话: snippets,
  };
  return { doc, actions, lines, raw, input };
}
export async function businessBriefs(
  ws: string,
  docs: Doc[],
  judge: (xs: Case[]) => Promise<string[]>,
): Promise<Brief[]> {
  const cases = docs
    .filter((d) => ws && ws === d.workspace && d.when && d.text.trim())
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(prepare);
  const answers = cases.length ? await judge(cases.map((t) => t.input)) : [];
  if (answers.length !== cases.length) throw Error('local brief count mismatch');
  return cases.map(({ doc, actions, lines, raw, input }, i) => {
    const blank = { doc, actions, lines, raw, terms: [] };
    const answer = answers[i];
    if (/[\r\n]/.test(answer)) return blank;
    const fields = norm(answer).split('|').map(norm);
    if (fields.length !== 4) return blank;
    const evidence = [...input.目标, ...input.决策, ...input.承诺, ...input.原话].map(norm);
    const verified = (s: string) =>
      s.length >= 2 &&
      s.length <= 16 &&
      /\p{L}/u.test(s) &&
      !generic.test(s) &&
      evidence.some((t) => t.includes(s)) &&
      raw.includes(s);
    const [goal, object, party, project] = fields;
    const work = [goal, object].find((t) => verified(t) && workTerms(t, '_', raw).length);
    if (!work) return blank;
    const delivery = object !== work && verified(object) ? object : undefined;
    const terms = [
      ...new Set([work, ...(delivery ? [delivery] : [])].flatMap((t) => workTerms(t, '_', raw))),
    ];
    return {
      ...blank,
      work,
      delivery,
      terms,
      party: verified(party) ? party : undefined,
      project: verified(project) ? project : undefined,
    };
  });
}

// Evaluate the single-meeting extraction against the directory only after inference.
// Never promote a recurring noun into a new organization or project by itself.
export function routeBriefs(
  ws: string,
  rows: Brief[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  reserved: string[],
  claims: SubjectClaim[],
  ranks: ReadonlyMap<string, string>,
  first: boolean,
) {
  const valid = rows.filter((r) => ws && r.doc.workspace === ws && r.doc.when && r.work);
  const entries = catalog.map((s) => ({ s, names: [s.name, ...(s.aliases ?? [])].map(norm) }));
  const protectedNames = new Set(reserved.map(norm));
  const links: { meeting: string; scope: string; source: number }[] = [];
  const groups: {
    meeting: string;
    kind: BusinessScope['kind'];
    id: string;
    name: string;
    sourceId: string;
    evidence: string[];
    nodes: string[];
  }[] = [];
  const review = new Set<string>();
  const recurring = new Set<string>();
  const confirmed = new Set<string>();
  const recognized = new Set<string>();
  const related = (d: Brief, u: Brief) =>
    (d.doc.family !== undefined && d.doc.family === u.doc.family) ||
    d.doc.id === u.doc.id ||
    d.raw.replace(/\s/g, '') === u.raw.replace(/\s/g, '');
  for (const d of valid) {
    const meeting = d.doc.id;
    const others = valid.filter((u) => !related(d, u) && (!first || u.doc.when < d.doc.when));
    if (others.some((u) => d.terms.some((t) => u.terms.includes(t)))) recurring.add(meeting);
    if (d.actions.some((n) => d.terms.some((t) => n.text.includes(t)))) confirmed.add(meeting);
    for (const kind of ['client', 'project'] as const) {
      const field = kind === 'client' ? 'party' : 'project';
      const name = d[field];
      if (!name || protectedNames.has(name)) continue;
      const refs = entries.filter((e) => e.names.includes(name));
      const longer = entries.flatMap((e) => e.names).filter((t) => t !== name && t.includes(name));
      const evidence = (row: Brief) => {
        const located = (s: string) => longer.reduce((v, n) => v.replaceAll(n, ' '), s).includes(name);
        const excluded = [
          ...row.lines,
          ...row.actions.map((n) => n.text),
          norm(row.doc.title),
          ...row.doc.goals.map(norm),
        ].some((s) => located(s) && veto.test(s));
        if (excluded) return;
        const independent = row.terms.filter((t) => !name.includes(t));
        const jointly = (s: string) => independent.some((t) => s.includes(t));
        const statements = row.lines.filter(located);
        const index = row.lines.findIndex((t) => located(t) && jointly(t));
        const nodes = row.actions.filter((n) => located(n.text) && jointly(n.text)).map((n) => n.key);
        if (index < 0 || (!nodes.length && statements.length < 2)) return;
        return { index, nodes };
      };
      if (
        refs.length === 1 &&
        refs[0].s.status === 'active' &&
        refs[0].s.kind === kind &&
        !deny.has(meeting + ':' + refs[0].s.id)
      )
        recognized.add(meeting);
      const source = evidence(d);
      if (!source) continue;
      review.add(meeting);
      if (refs.length) {
        if (refs.length !== 1) continue;
        const s = refs[0].s;
        if (s.kind !== kind || s.status !== 'active' || deny.has(meeting + ':' + s.id)) continue;
        if (
          kind === 'project' &&
          (ranks.get(meeting) !== s.id || norm(s.name) !== name || !source.nodes.length)
        )
          continue;
        links.push({ meeting, scope: s.id, source: source.index });
        continue;
      }
      if (entries.some((e) => e.names.some((t) => t.length > 1 && (t.includes(name) || name.includes(t)))))
        continue;
      const independent = others.filter(
        (t) => t[field] === name && t.terms.some((w) => !name.includes(w) && d.terms.includes(w)),
      );
      for (const prior of independent) {
        const other = evidence(prior);
        if (!other) continue;
        const typed = claims.filter(
          (c) =>
            c.workspaceId === ws &&
            c.sourceId &&
            norm(c.name) === name &&
            (c.meetingId === meeting || c.meetingId === prior.doc.id),
        );
        if (!typed.length || typed.some((c) => c.kind !== kind)) continue;
        const identities = new Set(typed.flatMap((c) => (c.entityId ? [c.entityId] : [])));
        if (identities.size > 1 || catalog.some((s) => s.entityId && identities.has(s.entityId))) continue;
        const nodes = [...source.nodes, ...other.nodes];
        if (
          !nodes.length ||
          (kind === 'project' &&
            (!source.nodes.length || !other.nodes.length || !norm(d.doc.title).includes(name)))
        )
          continue;
        const id = discoveredGroupId(ws, kind, name);
        if (deny.has(meeting + ':' + id) || deny.has(prior.doc.id + ':' + id)) continue;
        groups.push({
          meeting,
          kind,
          id,
          name,
          sourceId: typed[0].sourceId,
          evidence: [meeting, prior.doc.id],
          nodes,
        });
        break;
      }
    }
  }
  return { links, groups, review, recurring, confirmed, recognized };
}
