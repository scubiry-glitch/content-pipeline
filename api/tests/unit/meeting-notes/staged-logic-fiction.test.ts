import { expect, it } from 'vitest';
import { captureLogic, restoreLogic } from '../../../src/modules/meeting-notes/runs/staged/stageLogic.js';

// Invented prompts. Compact DeepSeek V4.1 Flash responses, with the original turn supplied by each fixture.
// Every returned quote equaled its full turn. The reversed order changed just one cue.
type Case = { src: string; quote: string; current: string; past: string[]; answers: string[][] };
const cases: Case[] = [
  {
    src: 'D1',
    quote: '铁路展厅改造决定拆出照明专项，主体计划继续。',
    current: '照明专项',
    past: ['铁路展厅改造'],
    answers: [['branch_of', 'H1', '铁路展厅改造', '决定拆出', '照明专项']],
  },
  {
    src: 'D2',
    quote: '因为试验片出现裂纹，我们决定更换材料。',
    current: '更换材料',
    past: ['试验片出现裂纹'],
    answers: [['caused_by', 'H1', '试验片出现裂纹', '因为', '更换材料']],
  },
  {
    src: 'D3',
    quote: '港区样房必须等防水验收通过才能交付钥匙。',
    current: '交付钥匙',
    past: ['防水验收通过'],
    answers: [['depends_on', 'H1', '防水验收通过', '必须等', '交付钥匙']],
  },
  {
    src: 'D4',
    quote: '今年同一个展台既要全程开放又要全程封闭，两项要求冲突，均未撤销。',
    current: '全程封闭',
    past: ['今年该展台全程开放'],
    answers: [['conflicts_with', 'H1', '全程开放', '冲突', '全程封闭']],
  },
  {
    src: 'D5',
    quote: '巡展验票由山岚社移交给芒果社，其他职责保持。',
    current: '芒果社接管巡展验票',
    past: ['山岚社负责巡展验票'],
    answers: [['handover_from', 'H1', '山岚社', '移交给', '芒果社']],
  },
  {
    src: 'D6',
    quote: '将南区导览和北区售票合并为游客服务。',
    current: '游客服务',
    past: ['南区导览', '北区售票'],
    answers: [
      ['merges_from', 'H1', '南区导览', '合并为', '游客服务'],
      ['merges_from', 'H2', '北区售票', '合并为', '游客服务'],
    ],
  },
  {
    src: 'D7',
    quote: '在东厅布展之后，另一个独立项目决定采购电脑。',
    current: '采购电脑',
    past: ['东厅布展'],
    answers: [],
  },
  {
    src: 'D8',
    quote: '我们已经废止旧的每月收款，改成每季收款。',
    current: '每季收款',
    past: ['每月收款'],
    answers: [],
  },
  {
    src: 'D9',
    quote: '玉兰社和白云社都出席了，分工不变，今天讨论茶水。',
    current: '白云社安排茶水',
    past: ['玉兰社管理场地'],
    answers: [],
  },
  {
    src: 'D10',
    quote: '旧馆修复项目只借用了新馆装饰方案的排版样式。',
    current: '旧馆修复项目',
    past: ['新馆装饰方案'],
    answers: [],
  },
  {
    src: 'D11',
    quote: '学期内每天开馆，暑期只在周三开馆，两项同时适用。',
    current: '暑期只在周三开馆',
    past: ['学期内每天开馆'],
    answers: [],
  },
  {
    src: 'D12',
    quote: '线路设计已经完成，后勤组另外决定给员工采购雨衣，两者无关。',
    current: '采购雨衣',
    past: ['线路设计'],
    answers: [],
  },
  {
    src: 'D1',
    quote: '铁路展厅改造不要拆出照明专项，这个提议被否决了。',
    current: '暂不拆出照明专项',
    past: ['铁路展厅改造'],
    answers: [],
  },
  {
    src: 'D2',
    quote: '更换材料与试验片出现裂纹无关，原因是供应商已经停产。',
    current: '更换材料',
    past: ['试验片出现裂纹'],
    answers: [],
  },
  {
    src: 'D3',
    quote: '防水验收通过与否，都能交付钥匙，两项没有前后要求。',
    current: '交付钥匙',
    past: ['防水验收通过'],
    answers: [],
  },
  {
    src: 'D4',
    quote: '今年展台上午全程开放，下午全程封闭，时间不同，两项要求不冲突。',
    current: '下午全程封闭',
    past: ['展台上午全程开放'],
    answers: [],
  },
  {
    src: 'D5',
    quote: '有人提议巡展验票由山岚社移交给芒果社，表决未通过，山岚社继续做。',
    current: '芒果社接管的提议被拒',
    past: ['山岚社负责巡展验票'],
    answers: [],
  },
  {
    src: 'D6',
    quote: '南区导览和北区售票将继续各自独立，暂不合并为游客服务。',
    current: '不设游客服务部门',
    past: ['南区导览', '北区售票'],
    answers: [],
  },
  {
    src: 'D7',
    quote: '图书馆改造的主体计划继续，另设独立的无障碍通道工作组推进其中一部分。',
    current: '无障碍通道工作组',
    past: ['图书馆改造'],
    answers: [['branch_of', 'H1', '图书馆改造', '另设独立的', '无障碍通道工作组']],
  },
  {
    src: 'D8',
    quote: '多亏了排水测试合格，我们才敢提前开放西馆。',
    current: '提前开放西馆',
    past: ['排水测试合格'],
    answers: [['caused_by', 'H1', '排水测试合格', '多亏了', '提前开放西馆']],
  },
  {
    src: 'D9',
    quote: '没有取得航展许可，绝对不能发售门票。',
    current: '发售门票',
    past: ['取得航展许可'],
    answers: [['depends_on', 'H1', '取得航展许可', '绝对不能', '发售门票']],
  },
  {
    src: 'D10',
    quote: '冷库必须零下五度储存，水产组却要求同一批货全程常温储存，两个要求都在执行，无法兼容。',
    current: '全程常温储存',
    past: ['零下五度储存'],
    answers: [['conflicts_with', 'H1', '零下五度储存', '无法兼容', '全程常温储存']],
  },
  {
    src: 'D11',
    quote: '讲解排班原由东岭社负责，从本周起改由飞鹤社接手。',
    current: '飞鹤社接手讲解排班',
    past: ['东岭社负责讲解排班'],
    answers: [['handover_from', 'H1', '东岭社', '改由', '飞鹤社']],
  },
  {
    src: 'D12',
    quote: '前台登记与后台核销从今天起归并到统一工单。',
    current: '统一工单',
    past: ['前台登记', '后台核销'],
    answers: [
      ['merges_from', 'H1', '前台登记', '归并到', '统一工单'],
      ['merges_from', 'H2', '后台核销', '归并到', '统一工单'],
    ],
  },
];
const kinds = ['branch_of', 'caused_by', 'depends_on', 'conflicts_with', 'handover_from', 'merges_from'];
for (const [name, rows] of [
  ['direct', cases.slice(0, 12)],
  ['reverse', cases.slice(0, 12).reverse()],
  ['negation and paraphrase', cases.slice(12)],
] as const) {
  it('replays the ' + name + ' fictional batch without external calls', () => {
    expect(new Set(rows.map((row) => row.src)).size).toBe(12);
    for (const { src, quote, current, past, answers } of rows) {
      const i = Number(src.slice(1)) - 1;
      const expected = name === 'negation and paraphrase' ? kinds[i - 6] : kinds[i];
      const context = {
        workspace: 'synthetic',
        meeting: 'current',
        day: '2026-01-03',
        turns: [quote],
        current: [{ label: src, key: 'mn.decision:current', text: current, turns: [1] }],
        history: past.map((text, j) => ({
          text,
          workspace: 'synthetic',
          day: '2026-01-01',
          meeting: 'prior' + j,
          key: (i % 6 === 4 ? 'mn.commitment:' : 'mn.decision:') + j,
          label: 'H' + (j + 1),
        })),
      };
      const evidence = answers.map(([kind, dst, old, cue, next]) => ({
        kind,
        dst,
        old,
        next,
        src,
        quote,
        turn: 1,
        cue: name === 'reverse' && src === 'D1' ? '拆出' : cue,
      }));
      const wanted = expected ? past.map(() => expected) : [];
      expect(evidence.map((x) => x.kind)).toEqual(wanted);
      expect(restoreLogic(context, captureLogic(context, evidence))).toEqual(evidence);
    }
  });
}
