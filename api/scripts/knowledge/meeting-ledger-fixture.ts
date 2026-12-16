// No database, model or caller-provided text. All examples are invented.
import {
  DISCOVERY_INSTRUCTION,
  growProjects,
  projectLedger,
  LEDGER_INSTRUCTION,
  resolveLedger,
} from '../../src/modules/meeting-notes/scope/projectLedger.js';
import type { WorkDoc } from '../../src/modules/meeting-notes/scope/stageWork.js';
const source = [
  [
    '星桥冷链一期',
    '青羽负责疫苗车厢的开门累计时长记录，停靠期间开启也计时，导出逐站明细。温度探头不归本期。',
  ],
  ['河湾无障碍', '木杉把馆内导览词拍成手语短片，交给展馆，按展柜编号同步播放。'],
  ['星桥冷链二期', '青羽只校准疫苗车的测温探头，验收要看零下二十度的读数漂移。'],
  ['南堤照明改造', '辰星给靠岸泊位换灯罩，光线不能直射驾驶室，验收时由船长试泊。'],
  ['河湾数字服务', '木杉接手展馆预约系统，按证件尾号错峰放票，新增家庭票改签。导览另行委托。'],
  ['南堤夜航保障', '辰星为外航道更新浮灯蓄电池，断电后连续八小时可识别。岸边设施不在合同内。'],
];
const tasks = [
  ['昨天低温标定时偏了两度，青羽得把传感器的偏差曲线和复测报告一起交。', 3],
  ['船长说倒船时驾驶台还是晃眼。辰星下周调整遮光角度，再安排一次试靠。', 4],
  ['只借鉴上回的展馆手册版式，具体做什么还没定。', 0],
  ['接送点开门的分钟数怎么又丢了？青羽补上每一站的开闭记录，把漏掉的停靠时间算进去。', 1],
  ['同一证件换了入馆时段却带不过去小孩那张。木杉把亲子票的变更流程补齐。', 5],
  ['辰星接到独立的新委托，月底要为山区学校交付一套雨水回收装置和维护说明。', -1],
  ['外海航标第六个小时就看不见了，辰星把储能单元退厂，重新做整夜续航试验。', 6],
  ['木杉的译员要重录第三段，听障观众切到下一个展柜时屏幕上仍在比划上一件藏品。', 2],
] as const;
export function ledgerFixture() {
  const workspace = 'fiction';
  const doc = (id: string, when: string, quote: string): WorkDoc => ({
    id,
    workspace,
    when,
    title: '例会',
    text: quote,
    goals: [],
    nodes: [{ kind: 'mn.commitment', key: 'fact-' + id, sourceText: quote, quote, originalAction: true }],
  });
  const older = source.map(([name, action], i) => doc('prior' + i, '1', name + '，' + action));
  const current = tasks.map(([line], i) => doc('case' + i, '3', line));
  const catalog = source.map(([name], i) => ({
    id: 'private' + i,
    kind: 'project' as const,
    name,
    status: 'active',
    workspace,
    createdAt: '0',
  }));
  const input = { workspace, docs: [...older, ...current], catalog, deny: new Set<string>() };
  const index = projectLedger(input);
  const arms = (['names', 'ledger'] as const).map((mode) => current.map((d) => index(d.id, true, mode)));
  const prompt = (cases: (typeof arms)[number]) =>
    LEDGER_INSTRUCTION +
    '\n以下八场虚构会议互相独立。共用一份目录，依次输出由八个对象组成的 JSON 数组，不解释。\n' +
    JSON.stringify({ projects: cases[0].request.projects, current: cases.map((c) => c.request.current) });
  const prompts = arms.map(prompt);
  const empty = projectLedger({ ...input, catalog: [] });
  const originCases = older.map((d) => empty(d.id, true));
  prompts.push(
    LEDGER_INSTRUCTION +
      '\n以下六场独立虚构会议的目录均为空。依次输出由六个对象组成的 JSON 数组，不解释。\n' +
      JSON.stringify({ projects: [], current: originCases.map((c) => c.request.current) }),
  );
  function score(arm: number, answers: unknown[]) {
    if (arm === 2) {
      const r = resolveLedger(originCases, answers);
      return {
        starts: r.pending,
        invalid: r.invalid,
        exact: source.filter(([name], i) => (answers[i] as { start?: string })?.start === name).length,
      };
    }
    const r = resolveLedger(arms[arm], answers);
    const stats = { hit: 0, wrong: 0, missed: 0, newCorrect: 0, abstainCorrect: 0, invalid: r.invalid };
    tasks.forEach(([, n], i) => {
      const picked = r.picks.find((p) => p.meeting === current[i].id);
      const a = answers[i] as { start?: string; at?: string };
      if (n > 0) {
        stats[!picked ? 'missed' : picked.origin === catalog[n - 1].id ? 'hit' : 'wrong']++;
        return;
      }
      if (n < 0 && a?.at === 'T1' && a.start && a.start.length >= 2 && !picked) stats.newCorrect++;
      if (n === 0 && a && typeof a === 'object' && !Array.isArray(a) && !Object.keys(a).length)
        stats.abstainCorrect++;
    });
    return stats;
  }
  // Reuse a fixed answer only when the entire per-meeting model input matches.
  async function replay(starts: unknown[], answers: unknown[]) {
    if (starts.length !== older.length || answers.length !== current.length) throw Error('misaligned replay');
    const replies = new Map(
      [...originCases, ...arms[1]].map((c, i) => [JSON.stringify(c.request), [...starts, ...answers][i]]),
    );
    const r = await growProjects({ ...input, catalog: [] }, async (request) => {
      const key = JSON.stringify(request);
      if (!replies.has(key)) throw Error('cold-start request differs');
      return replies.get(key);
    });
    return {
      first: r.first.picks.length,
      back: r.back.picks.length,
      confirmed: r.back.picks.filter((t) => t.evidence.some((e) => e.confirmedBy)).length,
      invalid: r.first.invalid + r.back.invalid,
    };
  }
  const keys = current.map((_, i) => 'Q' + (i + 1));
  const keyed = arms.map(
    (cases) =>
      LEDGER_INSTRUCTION +
      '\n以下为八场独立虚构会议，共用一份目录。返回单个 JSON 对象，顶层键必须为 Q1 至 Q8，每个值是该题回答。没有结论时保留题号，值为 {}。不要解释。\n' +
      JSON.stringify({
        projects: cases[0].request.projects,
        current: Object.fromEntries(cases.map((c, i) => [keys[i], c.request.current])),
      }),
  );
  function align(value: unknown) {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).length !== keys.length ||
      !keys.every((k) => Object.prototype.hasOwnProperty.call(value, k))
    )
      throw Error('invalid question set');
    return keys.map((k) => (value as Record<string, unknown>)[k]);
  }
  // Drop every original project name. Follow-up material can only be extracted
  // from these six invented utterances, never from arbitrary caller-provided text.
  const initial = source.map(([, action], i) => doc('initial' + i, '1', action));
  const blank = { ...input, docs: [...initial, ...current], catalog: [] };
  const emptyIndex = projectLedger(blank);
  const question = (cases: { request: (typeof arms)[number][number]['request'] }[]) =>
    DISCOVERY_INSTRUCTION +
    '\n以下为独立虚构会议，共用一份目录。按输入题号逐题回答，返回单个 JSON 对象，顶层键与输入题号完全相同。没有结论时保留题号，值为 {}。不要解释。\n' +
    JSON.stringify({
      projects: cases[0].request.projects,
      current: Object.fromEntries(cases.map((c, i) => ['Q' + (i + 1), c.request.current])),
    });
  const roots = initial.map((d) => emptyIndex(d.id, true));
  const unnamed = question(roots);
  function follow(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== initial.length)
      throw Error('misaligned origins');
    const starts = initial.map((_, i) => {
      const k = 'Q' + (i + 1);
      if (!Object.prototype.hasOwnProperty.call(raw, k)) throw Error('missing origin');
      return (raw as Record<string, unknown>)[k];
    });
    const seeds = initial.flatMap((d, i) => {
      const row = starts[i] as { start?: string; at?: string };
      if (
        !row ||
        row.at !== 'T1' ||
        typeof row.start !== 'string' ||
        !d.text.includes(row.start) ||
        Object.keys(row).length !== 2
      )
        return [];
      return [{ workspace, meeting: d.id, key: d.nodes[0].key, name: row.start, at: d.when }];
    });
    const cold = projectLedger(blank, seeds);
    const menu = current.map((d) => cold(d.id, true));
    async function back(rawAnswers: unknown) {
      const answers = align(rawAnswers);
      const replies = new Map(
        [...roots, ...menu].map((c, i) => [JSON.stringify(c.request), [...starts, ...answers][i]]),
      );
      const pending: { request: (typeof roots)[number]['request'] }[] = [];
      await growProjects(blank, async (request) => {
        const key = JSON.stringify(request);
        if (replies.has(key)) return replies.get(key);
        pending.push({ request });
        return {};
      });
      if (
        pending.some(
          (p) => JSON.stringify(p.request.projects) !== JSON.stringify(pending[0].request.projects),
        )
      )
        throw Error('different menus');
      async function assess(replayAnswers: unknown) {
        if (
          !replayAnswers ||
          typeof replayAnswers !== 'object' ||
          Object.keys(replayAnswers).length !== pending.length
        )
          throw Error('misaligned');
        for (const [i, p] of pending.entries()) {
          const key = 'Q' + (i + 1);
          if (!Object.prototype.hasOwnProperty.call(replayAnswers, key)) throw Error('missing answer');
          replies.set(JSON.stringify(p.request), (replayAnswers as Record<string, unknown>)[key]);
        }
        const r = await growProjects(blank, async (request) => {
          const key = JSON.stringify(request);
          if (!replies.has(key)) throw Error('unexpected input');
          return replies.get(key);
        });
        const correct = tasks.filter(
          ([, n], i) =>
            n > 0 &&
            r.first.picks.some(
              (p) => p.meeting === current[i].id && p.evidence[0].prior?.meeting === initial[n - 1].id,
            ),
        ).length;
        const backCorrect = tasks.filter(
          ([, n], i) =>
            n > 0 &&
            r.back.picks.some(
              (p) => p.meeting === current[i].id && p.evidence[0].prior?.meeting === initial[n - 1].id,
            ),
        ).length;
        return {
          backCorrect,
          offered: menu[0].request.projects.length,
          correct,
          wrong: r.first.picks.length - correct,
          back: r.back.picks.length,
          confirmed: r.back.picks.filter((p) => p.evidence.some((e) => e.confirmedBy)).length,
          invalid: r.first.invalid + r.back.invalid,
        };
      }
      return { prompt: pending.length ? question(pending) : '', count: pending.length, assess };
    }
    return { prompt: question(menu), back };
  }
  return { prompts, score, replay, keyed, align, unnamed, follow };
}
