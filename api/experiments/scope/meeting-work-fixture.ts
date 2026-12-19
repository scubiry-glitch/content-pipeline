// Fiction only. Deliberately accepts no database, workspace, or user text.
import {
  workIndex,
  WORK_INSTRUCTION,
  resolveWork,
  type WorkDoc,
} from '../../src/modules/meeting-notes/scope/stageWork.js';

const scenes = [
  ['冯工周五负责交付月港夜航的浮标灯，断电续航八小时。', '冯工还独立承接候鸟救护站，月末交付首套收治手册。'],
  ['周岚为林海展柜做最后一次气密测试，周五交付报告。'],
  ['施明负责修复四季送餐系统的离线签收，周三交付新版。'],
  ['卢青承接泉水巡检计划，周五提交首月水质图。'],
  ['本月只讨论场地租金，没有确定由谁推进哪个项目。'],
  ['程欣受托开发手语词典，月底移交首版词条。'],
  ['上回的收治手册验收退回了，冯工明天补上鸟类隔离步骤后再提交。'],
  ['周岚今天复核上次的气密测试报告，柜体封条漏气的部分下周重测。'],
  ['离线签收已经封账，与今天无关。施明另接屋顶集水，月底独立交付雨水回收原型。'],
  ['首月水质图已经收到，卢青下周补交缺失的三个采样点。'],
  ['冯工也在场，刚才两个项目只是举例，这次没有选定任何工作。'],
  ['上回那批手语词条已经签收，程欣下周按审核意见修订其中五条。'],
];
export function fixture() {
  const workspace = 'fiction';
  const docs: WorkDoc[] = scenes.map((lines, i) => ({
    workspace,
    id: String(i + 1),
    when: i < 6 ? '1' : '2',
    title: '工作讨论',
    goals: [],
    text: lines.join(' '),
    nodes: lines.map((quote, j) => ({
      key: 'line' + (j + 1),
      kind: 'mn.commitment',
      quote,
      sourceText: quote,
      originalAction: true,
    })),
  }));
  const catalog = ['月港夜航', '林海展柜', '四季送餐系统'].map((name, i) => ({
    workspace,
    id: String(i + 1),
    name,
    kind: 'project' as const,
    createdAt: '0',
    status: 'active',
  }));
  // Source order is fixed independently of model outputs. Backfill sees the same evidence.
  const prepare = workIndex({ workspace, docs, catalog, deny: new Set() });
  const candidates = [
    ['3', '1', '2', '4', '6'],
    ['1', '6', '2', '5', '4'],
    ['2', '3', '6', '4', '1'],
    ['2', '6', '3', '4', '5'],
    ['5', '2', '1', '4', '3'],
    ['6', '1', '4', '2', '3'],
  ];
  function packets(first: boolean) {
    return docs.map((d, i) => prepare(d.id, candidates[i - 6] ?? [], first));
  }
  const frozen = packets(true);
  const sizes = [6, 3, 3];
  const prompts = [0, 6, 9].map(
    (n, i) =>
      WORK_INSTRUCTION +
      `\n以下是${i ? '三' : '六'}则各自独立的虚构题。按输入顺序返回${i ? '三' : '六'}个数组组成的 JSON 数组，如有多个互相独立的项目，请分别列出以供核查。只填写项目，不判断相关方。不要写解释。每道题只使用该题的资料。\n` +
      JSON.stringify(frozen.slice(n, n + sizes[i]).map((t) => t.request)),
  );
  function grade(batches: unknown[]) {
    if (
      batches.length !== sizes.length ||
      !batches.every((t, i) => Array.isArray(t) && t.length === sizes[i] && t.every(Array.isArray))
    )
      throw Error('bad batch');
    const answers = batches.flat().map((row, i) => ({ meeting: docs[i].id, raw: JSON.stringify(row) }));
    const first = resolveWork(frozen, answers),
      back = resolveWork(packets(false), answers);
    return { first, back };
  }
  return { prompts, grade };
}
