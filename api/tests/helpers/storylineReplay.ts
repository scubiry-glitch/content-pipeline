// S0.1 只读测试夹具。调用两端原有的组装器和路由，唯一的数据库是下方的合成查询适配器。
import { assembleTopicBriefs } from '../../src/modules/meeting-notes/l3/topicCluster.js';
import {
  buildSuggestContext,
  scoreMeeting,
  pickSuggestions,
} from '../../src/modules/meeting-notes/scope/suggestScorer.js';
import { readDiagnosedAggregation } from '../../src/modules/content-library/storylines/diagnosticRepository.js';
import { planSubjectRoutes, routeKey } from '../../src/modules/content-library/storylines/ruleRouting.js';

export type Mode = 'empty' | 'existing';
type Options = {
  denied?: number[];
  outside?: number[];
  withdrawn?: string[];
  exclude?: string;
  readFailure?: boolean;
};
type Fact = { meeting: number; id: string; kind: 'decision' | 'question' | 'commitment' | 'risk'; text: string };
const facts: Fact[] = [
  { meeting: 1, id: 'd1', kind: 'decision', text: '星港项目由青屿社（简称青社）验收，付款周期七天' },
  { meeting: 1, id: 'r1', kind: 'risk', text: '收款账号未核验，存在错付风险' },
  { meeting: 2, id: 'q2', kind: 'question', text: '青社再次询问付款周期是否仍为七天' },
  { meeting: 3, id: 'c3', kind: 'commitment', text: '周五提交两种到账安排的成本表' },
  { meeting: 4, id: 'd4', kind: 'decision', text: '青屿社另行启动北湾项目，更新展厅设备' },
  { meeting: 5, id: 'q5', kind: 'question', text: '星港项目的青社能否在验收后一周内收到货款' },
  { meeting: 6, id: 'q6', kind: 'question', text: '星港项目未验收时青社反对提前付款，如何处理' },
  { meeting: 7, id: 'q7', kind: 'question', text: '澄江社提出新方向，海岛配送如何试点' },
  { meeting: 8, id: 'd8', kind: 'decision', text: '星港项目与青社正式批准付款周期改为三天，取代七天方案' },
];
// 评分专用，绝不输入聚合器。
const issue = new Map(
  Object.entries({
    d1: '付款',
    q2: '付款',
    c3: '付款',
    q5: '付款',
    q6: '付款',
    d8: '付款',
    r1: '账户',
    d4: '设备',
    q7: '配送',
  }),
);
const order = [...new Set(facts.map((f) => f.meeting))];
const at = (m: number) => new Date(Date.UTC(2026, 0, m)).toISOString();
const mid = (f: Fact) => 'm' + f.meeting;
const agency = '青屿社';
const config = {
  external_id: 'pay',
  topic_id: 'issue1',
  label: '付款周期',
  subject_id: 'a',
  subject: agency,
  data: { subjectsAny: [agency], matchAny: ['付款'], signal: 'high', priority: 80 },
};

function meetingCards(input: Fact[]) {
  const by = (k: Fact['kind']) => input.filter((f) => f.kind === k);
  const topics = assembleTopicBriefs({
    targetKind: 'scope',
    targetId: 'replay',
    title: '合成回放',
    decisions: by('decision').map((f) => ({ id: f.id, title: f.text, meeting_id: mid(f) })),
    questions: by('question').map((f) => ({ id: f.id, text: f.text, status: 'open', first_meeting: mid(f) })),
    commitments: by('commitment').map((f) => ({
      id: f.id,
      text: f.text,
      state: 'open',
      unowned: true,
      meeting_id: mid(f),
    })),
    risks: by('risk').map((f) => ({ id: f.id, text: f.text, first_meeting: mid(f) })),
    assumptions: [],
    judgments: [],
    tensions: [],
    counterfactuals: [],
    relations: by('decision')
      .filter((f) => f.text.includes(agency))
      .map((f) => ({
        id: 'e' + f.id,
        src_type: 'decision',
        src_id: f.id,
        dst_type: 'content.entity',
        dst_id: 'a',
        rel: 'about',
        status: 'active',
      })),
  }).topics;
  return topics.map((t) =>
    [
      ...new Set(
        [
          ...t.decisions.flatMap((d) => [d, ...d.commitments]),
          ...t.openQuestions,
          ...t.risks,
          ...t.stances.flatMap((s) => s.progress),
        ].map((n) => n.id),
      ),
    ].sort(),
  );
}

const failure = new Error('synthetic projection failure');
async function knowledge(input: Fact[], existing: boolean, opts: Options, now: Date) {
  const fixture = (sql: string) => {
    if (sql.startsWith('SELECT to_regclass')) return [{ ready: sql.includes('member_decisions') }];
    if (sql.includes('FROM content_storyline_member_decisions'))
      return opts.exclude
        ? [{ key: routeKey('pay'), kind: 'meeting_question', id: opts.exclude, included: false }]
        : [];
    if (sql.includes('SELECT c.external_id')) return existing ? [config] : [];
    if (sql.includes('SELECT a.alias, r.name')) return existing ? [{ alias: '青社', name: agency }] : [];
    if (sql.includes('AS signals FROM workspaces')) return [{ signals: existing }];
    if (sql.includes('SELECT id,name FROM kernel_registry_entries'))
      return existing ? [{ id: 'a', name: agency }] : [];
    if (sql.includes('WITH RECURSIVE entries'))
      return existing
        ? [{ id: 'issue1', label: config.label, groups: [], aliases: [config.label], origins: ['issue1'] }]
        : [];
    if (sql.includes('FROM v_question_ledger q')) {
      if (opts.readFailure) throw failure;
      return input
        .filter((f) => f.kind === 'question')
        .map((f) => ({ id: f.id, title: f.text, at: at(f.meeting) }));
    }
    if (sql.includes(' x JOIN v_mn_meeting')) {
      const kind = sql.includes('FROM mn_decisions x')
        ? 'decision'
        : sql.includes('FROM mn_commitments x')
          ? 'commitment'
          : null;
      return input.filter((f) => f.kind === kind).map((f) => ({ id: f.id, t1: f.text, at: at(f.meeting) }));
    }
    if (sql.includes('FROM content_storylines s LEFT JOIN') || sql.includes('AS kr_id')) return [];
    throw new Error('Unhandled replay query: ' + sql.slice(0, 90));
  };
  const db = { query: async (sql: string) => ({ rows: fixture(sql) }) };
  try {
    return await readDiagnosedAggregation(db, 'fixture', null, now, ['meeting_question', 'meeting_signal']);
  } catch (error) {
    if (error !== failure) throw error;
    return null;
  }
}

// 交付记录按会议 ID 去重并按业务日期读取。撤回和改绑是权威输入快照，未模拟生产事件总线。
export async function replay(mode: Mode, delivered = order, opts: Options = {}) {
  const existing = mode === 'existing';
  const input = facts.filter(
    (f) =>
      delivered.includes(f.meeting) &&
      !opts.denied?.includes(f.meeting) &&
      !opts.outside?.includes(f.meeting) &&
      !opts.withdrawn?.includes(f.id),
  );
  const cards = meetingCards(input);
  const last = input.at(-1)?.meeting ?? 0;
  const result = await knowledge(input, existing, opts, new Date(at(last)));
  const lines = result?.view.lines.map((l) => l.members.map((n) => n.id).sort()) ?? null;
  const hits = new Set(
    result &&
      planSubjectRoutes(result.inputs.rules, result.inputs.candidates).changed.flatMap((s) =>
        s.lines.flatMap((l) => l.nodes.map((n) => n.id)),
      ),
  );
  const rows = input.map(({ id, meeting, kind }) => {
    const candidate = result?.inputs.candidates.find((c) => c.id === id);
    const visible = lines?.some((l) => l.includes(id)) ?? false;
    const review = result?.view.review.find((r) => r.id === id);
    const reason =
      kind === 'risk'
        ? 'risk'
        : !result
          ? 'read-error'
          : visible
            ? 'visible'
            : review?.reason === 'protected' && opts.exclude === id
              ? 'excluded'
              : (review?.reason ??
                (!candidate && kind !== 'question' && !result.inputs.gate.signalTypes.includes(kind)
                  ? 'disabled'
                  : 'unexplained'));
    return {
      id,
      meeting,
      candidate: !!candidate,
      hit: hits.has(id),
      visible,
      reason,
      card: cards.findIndex((group) => group.includes(id)),
    };
  });
  const mixed = cards.filter((ids) => new Set(ids.map((id) => issue.get(id))).size > 1);
  const fragmented = [...new Set(input.map((f) => issue.get(f.id)))].filter(
    (label) => cards.filter((ids) => ids.some((id) => issue.get(id) === label)).length > 1,
  );
  const scopes = existing ? [{ id: 'p', name: '星港项目', names: ['星港项目'], kind: 'project' as const }] : [];
  const bindings = input
    .filter((f) => existing && f.meeting === 1 && f.kind === 'decision')
    .map((f) => ({ meetingId: mid(f), scopeId: 'p' }));
  const ctx = buildSuggestContext({ scopes, bindings, participants: [], personNames: {}, lines: [] });
  const suggestions = pickSuggestions(
    scoreMeeting(ctx, {
      id: 'm' + last,
      title: '',
      body: input
        .filter((f) => f.meeting === last)
        .map((f) => f.text)
        .join(' '),
    }),
    'project',
  ).map((s) => s.scopeId);
  const current = input.filter((f) => f.meeting === last && f.kind !== 'risk');
  const scopeState = bindings.some((b) => b.meetingId === 'm' + last)
    ? 'preset'
    : suggestions.length
      ? 'suggested'
      : 'missing';
  const checks = [
    {
      target: 'subject',
      pass:
        current.length > 0 &&
        current.every((f) =>
          result?.inputs.candidates.some(
            (c) => c.id === f.id && c.subjects.includes(last === 7 ? '澄江社' : agency),
          ),
        ),
    },
    { target: 'scope', pass: scopeState === 'preset' },
    {
      target: 'storyline',
      pass:
        current.length > 0 &&
        current.every((f) => {
          const expected = input.filter((g) => issue.get(g.id) === issue.get(f.id)).map((g) => g.id);
          return lines?.some((ids) => ids.length === expected.length && expected.every((id) => ids.includes(id)));
        }),
    },
  ];
  const reasons: Record<string, number> = {};
  for (const row of rows) reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
  const totals = {
    raw: rows.length,
    cards: cards.length,
    singles: cards.filter((g) => g.length === 1).length,
    candidates: result?.inputs.candidates.length ?? null,
    hits: result ? hits.size : null,
    visible: result ? rows.filter((r) => r.visible).length : null,
    lines: lines?.length ?? null,
  };
  const status = !result ? 'read-error' : !rows.length ? 'empty' : 'ok';
  return { status, totals, reasons, rows, cards, lines, mixed, fragmented, suggestions, scopeState, checks };
}

export async function series(mode: Mode) {
  return Promise.all(order.map((_, i) => replay(mode, order.slice(0, i + 1))));
}
