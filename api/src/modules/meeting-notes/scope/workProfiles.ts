import type { TypedMeetingSubject } from '../../content-library/index.js';
import type { BusinessMeeting, BusinessScope } from './businessScope.js';
import { discoveredGroupId } from './scopeDiscovery.js';

const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const compact = (s: string) => norm(s).replace(/\s+/g, '');
const negative = /仅提及|只举例|例如|比如|备选|未入选|不参与|不属于|无关|不涉及|排除在外/;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const vague = new Set(
  `公司 集团 部门 团队 平台 客户 银行 机构 企业 组织 项目 方案 产品 问题
会议 后续 本次 计划 事项 工作 安排 服务 业务 合作 管理 相关 进行 负责
交付 确定 需要 完成 推进 讨论 确认 我们 对方 我方 本公司 供应商 市场 其他
系统 任务 负责人 对接 支持 提供 目标 沟通 进展 进度 分析 数据 评估 策略
总结 复盘 交流 执行 汇报 规划 运营 流程 技术 周会 月度 内部 季度 方向
优化 落地`.split(/\s+/),
);
const valid = (s: string) => s.length >= 2 && s.length <= 80 && /\p{L}/u.test(s) && !vague.has(s);
const contains = (s: string, n: string) =>
  s.includes(n) && (!/^[a-z0-9]+$/.test(n) || s.split(/[^a-z0-9]+/).includes(n));

// An object must connect the typed fact, its verbatim source and an independent
// execution node. A transcript or an embedding by itself proves no work.
export function workTerms(object: string, name: string, quote: string) {
  const text = norm(object).replaceAll(name, ' ');
  const words = [...segmenter.segment(text)].filter((s) => s.isWordLike).map((s) => s.segment);
  if (
    text.length <= 16 &&
    words.length > 1 &&
    (text.length === 2 || words.some(valid)) &&
    words.join('') === text
  )
    words.unshift(text);
  return [...new Set(words.filter((w) => valid(w) && !name.includes(w) && contains(quote, w)))];
}
type Act = { key: string; text: string; owned: boolean };
type Work = {
  fact: string;
  entity: string;
  kind: string;
  label: string;
  name: string;
  terms: string[];
  act: Act;
  named: boolean;
  focus: boolean;
  direct: boolean;
};
type Input = {
  workspace: string;
  id: string;
  family: string;
  when: string;
  body: string;
  goals: string[];
  actions: Act[];
  work: Work[];
  identities: { name: string; id: string; kind: string; fact: string; quote: string; direct: boolean }[];
};

export function workEvidence(ws: string, docs: BusinessMeeting[], facts: TypedMeetingSubject[]): Input[] {
  const byMeeting = new Map<string, TypedMeetingSubject[]>();
  for (const f of facts) {
    if (
      !ws ||
      ws !== f.workspaceId ||
      !f.subjectEntityId ||
      !f.id ||
      !f.subject?.trim() ||
      !f.object?.trim() ||
      !f.predicate?.trim() ||
      !f.quote?.trim() ||
      !Number.isFinite(f.confidence) ||
      f.confidence < 0.65
    )
      continue;
    if (!byMeeting.has(f.meetingId)) byMeeting.set(f.meetingId, []);
    byMeeting.get(f.meetingId)!.push(f);
  }
  return docs
    .filter((m) => m.when && m.text.trim())
    .map((m) => {
      const body = norm(m.text),
        source = compact(body);
      const goals = [m.title, ...m.goals].map(norm);
      const actions = m.nodes
        .filter((n) => n.key && (n.kind === 'mn.decision' || n.kind === 'mn.commitment'))
        .map((n) => ({ key: n.key, text: norm(n.text), owned: n.kind === 'mn.decision' || !!n.actor }));
      const excluded = [...goals, ...actions.map((a) => a.text), ...body.split(/[。!?;\n]/)].filter((s) =>
        negative.test(s),
      );
      const work: Work[] = [],
        identities: Input['identities'] = [];
      for (const f of byMeeting.get(m.id) ?? []) {
        const name = norm(f.subject),
          quote = norm(f.quote);
        if (
          !valid(name) ||
          !contains(body, name) ||
          compact(quote).length < 6 ||
          !source.includes(compact(quote))
        )
          continue;
        const entity = f.subjectEntityId!;
        identities.push({
          name,
          id: entity,
          kind: f.entityType,
          fact: f.id,
          quote: compact(quote),
          direct: contains(quote, name) && !negative.test(quote),
        });
        if (
          !['company', 'organization', 'project'].includes(f.entityType) ||
          negative.test(quote) ||
          excluded.some((t) => contains(t, name))
        )
          continue;
        const words = workTerms(f.object, name, quote);
        const direct = contains(quote, name);
        for (const act of actions) {
          if (negative.test(act.text)) continue;
          const named = contains(act.text, name);
          if (!named && !direct) continue;
          const terms = words.filter((t) => contains(act.text, t));
          if (!terms.length) continue;
          const focus = goals.some((g) => contains(g, name) || terms.some((t) => contains(g, t)));
          if (!named && (!act.owned || !focus)) continue;
          work.push({
            fact: f.id,
            entity,
            kind: f.entityType,
            label: f.subject,
            name,
            terms,
            act,
            named,
            focus,
            direct,
          });
        }
      }
      return {
        workspace: ws,
        id: m.id,
        family: m.family ?? source,
        when: m.when,
        body,
        goals,
        actions,
        work,
        identities,
      };
    })
    .sort((a, b) => a.when.localeCompare(b.when) || a.id.localeCompare(b.id));
}

type Proof = { meeting: string; evidence: string[]; facts: string[]; nodes: string[] };
type Link = Proof & { scope: string };
type Group = Proof & { kind: 'client'; name: string; sourceId: string; id: string };

function sharedObject(a: Work, b: Work) {
  const shared = a.terms.filter((t) => b.terms.includes(t));
  // A single short word is weak unless both actions explicitly name the same organization.
  return (
    shared.some((t) => t.length >= 3) ||
    shared.length >= 2 ||
    (shared.length > 0 && a.named && b.named && a.focus && b.focus)
  );
}
function names(s: BusinessScope) {
  return [s.name, ...(s.aliases ?? [])].map(norm).filter(valid);
}
function projectProof(
  m: Input,
  project: BusinessScope,
  competitors: BusinessScope[],
  labels: string[],
  byName: Map<string, BusinessScope[]>,
  protectedKeys: Set<string>,
  deny: ReadonlySet<string>,
  identities: Input['identities'],
  verified: Work[],
): Link | undefined {
  const [title, ...goals] = m.goals;
  if (deny.has(m.id + ':' + project.id) || negative.test(title)) return;
  const competing = (text: string) => competitors.some((s) => names(s).some((n) => contains(text, n)));
  if (m.goals.some(competing)) return;
  // Remove pasted headings before checking the original and strip names before
  // looking for common work. Another project's action cannot verify this title.
  const source = title ? m.body.replaceAll(title, ' ') : m.body;
  const clean = (s: string) => labels.reduce((t, l) => t.replaceAll(l, ' '), s);
  const excluded = [...m.goals, ...m.actions.map((a) => a.text), ...source.split(/[。!?;\n]/)].filter((t) =>
    negative.test(t),
  );
  const trace = { meeting: m.id, scope: project.id, evidence: [m.id] };
  for (const n of names(project)) {
    if (byName.get(n)?.length !== 1 || protectedKeys.has(n) || excluded.some((t) => contains(t, n))) continue;
    if (
      identities.some(
        (i) => i.name === n && (i.kind !== 'project' || (project.entityId && project.entityId !== i.id)),
      )
    )
      continue;
    const longer = labels.filter((l) => l !== n && l.includes(n));
    const standalone = (s: string) =>
      contains(
        longer.reduce((t, l) => t.replaceAll(l, ' '), s),
        n,
      );
    if (!standalone(source) || !m.goals.some(standalone)) continue;
    // A verified business object can also confirm a project explicitly
    // named in both the goal and its execution node.
    const named = verified.find((w) => w.focus && w.act.owned && standalone(w.act.text));
    if (!competitors.length && named) return { ...trace, facts: [named.fact], nodes: [named.act.key] };
    if (standalone(title)) {
      const words = workTerms(clean(title), n, clean(source));
      const nodes = m.actions
        .filter(
          (a) =>
            !negative.test(a.text) &&
            !competing(a.text) &&
            words.some(
              (w) =>
                contains(clean(a.text), w) && goals.some((g) => !negative.test(g) && contains(clean(g), w)),
            ),
        )
        .map((a) => a.key);
      if (nodes.length) return { ...trace, facts: [], nodes };
    }
  }
}
export function planWork(
  ws: string,
  input: Input[],
  catalog: BusinessScope[],
  deny: ReadonlySet<string>,
  reserved: string[],
  protectedNames: string[],
  ranks: ReadonlyMap<string, string>,
  first: boolean,
) {
  const docs = input.filter((m) => ws && m.workspace === ws);
  const reservedKeys = new Set(reserved.map(norm)),
    protectedKeys = new Set(protectedNames.map(norm));
  const projects = catalog.filter((s) => s.kind === 'project');
  const labels = catalog.flatMap(names).sort((a, b) => b.length - a.length);
  const byName = new Map<string, BusinessScope[]>();
  for (const s of catalog)
    for (const n of new Set(names(s))) {
      if (!byName.has(n)) byName.set(n, []);
      byName.get(n)!.push(s);
    }
  const links: Link[] = [],
    groups: Group[] = [];
  const decided = new Set<string>();
  for (const m of docs) {
    const visible = docs.filter((p) => !first || p === m || p.when < m.when);
    const identities = visible.flatMap((p) => p.identities);
    const verified = m.work.filter((w) => {
      const { name, entity } = w;
      if (
        protectedKeys.has(name) ||
        identities.some(
          (i) =>
            (i.name === name || i.id === entity) && (i.name !== name || i.id !== entity || i.kind !== w.kind),
        )
      )
        return false;
      const matches = byName.get(name) ?? [];
      const current = matches[0];
      if (
        matches.length > 1 ||
        (current &&
          (current.status !== 'active' ||
            (current.entityId && current.entityId !== entity) ||
            deny.has(m.id + ':' + current.id)))
      )
        return false;
      if (current && (w.kind === 'project') !== (current.kind === 'project')) return false;
      if (catalog.some((s) => s.entityId === entity && s !== current)) return false;
      return true;
    });
    const contenders = projects.filter((s) =>
      names(s).some((n) => m.goals.some((g) => contains(g, n)) || m.actions.some((a) => contains(a.text, n))),
    );
    const project = projects.find((s) => s.id === ranks.get(m.id) && s.status === 'active');
    if (project) {
      const proof = projectProof(
        m,
        project,
        contenders.filter((s) => s !== project),
        labels,
        byName,
        protectedKeys,
        deny,
        identities,
        verified,
      );
      if (proof) {
        links.push(proof);
        decided.add(m.id + ':' + project.id);
      }
    }
    for (const w of verified) {
      const { name, entity } = w;
      const current = byName.get(name)?.[0];
      const proof = { meeting: m.id, evidence: [m.id], facts: [w.fact], nodes: [w.act.key] };
      if (w.kind === 'project' || (current && current.kind !== 'client')) continue;
      if (!current && (reservedKeys.has(name) || labels.some((t) => t.includes(name) || name.includes(t))))
        continue;
      const id = current?.id ?? discoveredGroupId(ws, 'client', name);
      const key = m.id + ':' + id;
      if (decided.has(key) || deny.has(key)) continue;
      const nested = labels.filter((t) => t !== name && t.includes(name));
      const standalone = (p: Input) =>
        contains(
          nested.reduce((s, k) => s.replaceAll(k, ' '), p.body),
          name,
        );
      if (!standalone(m)) continue;
      const primary = m.identities.find((t) => t.fact === w.fact)!;
      const additional = m.identities.find(
        (t) =>
          t.id === entity &&
          t.fact !== w.fact &&
          t.direct &&
          !t.quote.includes(primary.quote) &&
          !primary.quote.includes(t.quote),
      );
      const supported = additional && m.goals.some((t) => contains(t, name));
      if (
        current &&
        w.named &&
        w.focus &&
        w.act.owned &&
        (supported || (w.direct && w.terms.some((t) => t.length >= 3)))
      ) {
        links.push({
          ...proof,
          scope: id,
          facts: supported ? [w.fact, additional.fact].sort() : proof.facts,
        });
        decided.add(key);
        continue;
      }
      for (const p of visible) {
        if (p.family === m.family || deny.has(p.id + ':' + id) || !standalone(p)) continue;
        const prior = p.work.find(
          (x) =>
            x.entity === entity &&
            x.name === name &&
            sharedObject(w, x) &&
            (x.direct || w.direct) &&
            (w.focus || x.focus),
        );
        if (!prior) continue;
        const trace = {
          meeting: m.id,
          evidence: [m.id, p.id].sort(),
          facts: [w.fact, prior.fact].sort(),
          nodes: [w.act.key, prior.act.key].sort(),
        };
        if (current) links.push({ ...trace, scope: id });
        else groups.push({ ...trace, kind: 'client', name: w.label, id, sourceId: w.fact });
        decided.add(key);
        break;
      }
    }
  }
  return { links, groups };
}
