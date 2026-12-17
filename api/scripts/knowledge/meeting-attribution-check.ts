// Synthetic controls only. Mirror the assignment, not just the order of options.
import { judgeAttribution, verifyPairs } from '../../src/modules/meeting-notes/scope/attribution.js';
import { localEvidenceJudge } from './scope-judgment.js';

const root = process.argv[2];
if (!root) throw Error('offline judge root required');
const jobs = [
  ['蓝湖工程', '春岭工程', '安装排水管道'],
  ['港城印务', '晴川印务', '印刷宣传画册'],
  ['通泽医药', '南泉医药', '提交药品检测报告'],
  ['海风物流', '溪山物流', '运送冷链设备'],
  ['古城文创', '长川文创', '设计展馆海报'],
  ['北岭机械', '云桥机械', '维护车间机床'],
];
const catalog = jobs
  .flatMap(([a, b]) => [a, b])
  .map((name, i) => ({ name, id: String(i), kind: 'client' as const, status: 'active' }));
const docs = jobs.flatMap(([, , work], i) => {
  const candidates = [String(i * 2), String(i * 2 + 1)];
  return [0, 1, 2].map((v) => {
    const expected = candidates[v],
      other = candidates[v === 0 ? 1 : 0];
    const a = catalog[Number(expected ?? candidates[0])].name,
      b = catalog[Number(other)].name;
    const lines =
      v === 2
        ? [`是否委托${a}${work}尚未决定`, `${b}也只是备选`]
        : [`确定由${a}负责${work}`, `仅参考${b}的旧方案`];
    const speech =
      v === 2
        ? [`还没决定是否请${a}${work}`, `${b}也在备选名单里`]
        : [`${a}承诺明天${work}`, `${b}过去的案例供参考`];
    if (v === 1) lines.reverse();
    else speech.reverse();
    return {
      expected,
      id: String(i * 3 + v),
      workspace: 'demo',
      title: '',
      goals: [],
      when: '1',
      text: speech.join('。'),
      nodes: lines.map((sourceText, k) => ({
        key: String(k),
        sourceText,
        text: sourceText,
        kind: 'mn.decision',
      })),
      links: new Set<string>(),
      candidates,
    };
  });
});
// Separate wording controls. Change the status or the actual job without
// changing the supplier. Keep these out of the prompt demonstrations.
const challenge = [
  ['工地排水管道由蓝湖工程安装', '周二蓝湖工程要到现场安装排水管道', true],
  ['宣传画册交给港城印务印刷', '港城印务说今天肯定能把宣传画册印刷好', true],
  ['通泽医药本周提交药品检测报告', '通泽医药这周会提交检测报告给质检部', true],
  ['海风物流负责运送冷链设备', '冷链设备让海风物流下周运送到仓库', true],
  ['古城文创承接展馆海报设计', '会后古城文创就开始设计展馆海报', true],
  ['北岭机械去车间维护机床', '机床维护的事北岭机械已经接下来了', true],
  ['蓝湖工程承担排水管道安装', '蓝湖工程前年装过排水管道，这回我们自己安装', false],
  ['港城印务负责印刷宣传画册', '港城印务只负责印刷餐券，宣传画册交给别家', false],
  ['通泽医药提交药品检测报告', '通泽医药要是能把药品检测报告发来就好了', false],
  ['明天海风物流运送冷链设备', '海风物流说他们不会运送冷链设备', false],
  ['古城文创做展馆海报设计', '古城文创寄来了以前的展馆海报设计样张', false],
  ['北岭机械负责维护车间机床', '北岭机械接的活是清理库房，维护车间机床由厂里自己做', false],
] as const;
const holdout = challenge.map(([sourceText, text, ok], i) => {
  const base = docs[(i % jobs.length) * 3];
  return {
    ...base,
    id: 'control' + i,
    expected: ok ? base.expected : undefined,
    text,
    nodes: [{ ...base.nodes[0], text: sourceText, sourceText }],
  };
});
async function check() {
  const paired = process.argv.includes('--pair');
  const rows = paired
    ? await verifyPairs(
        'demo',
        [...docs, ...holdout],
        catalog,
        new Set(),
        [],
        (xs) => localEvidenceJudge(root, xs, 'pair'),
        (xs) => localEvidenceJudge(root, xs, 'doubt'),
      )
    : await judgeAttribution('demo', [...docs, ...holdout], catalog, new Set(), [], (xs) =>
        localEvidenceJudge(root, xs, 'attribution'),
      );
  for (const mode of paired
    ? (['paired', 'linked', 'direct'] as const)
    : (['action', 'raw', 'both', 'named', 'grounded'] as const)) {
    const hit = (id: number) => rows.find((r) => r.meeting === String(id))?.[mode];
    const positives = docs.filter((d) => d.expected);
    const correct = positives.filter((d) => hit(+d.id) === d.expected).length;
    const reversed = jobs.filter((_, i) =>
      [i * 3, i * 3 + 1].every((j) => hit(j) === docs[j].expected),
    ).length;
    const wrong = positives.filter((d) => hit(+d.id) && hit(+d.id) !== d.expected).length;
    const background = docs.filter((d) => !d.expected && hit(+d.id)).length;
    const held = holdout.filter((d) => rows.some((r) => r.meeting === d.id && r[mode]));
    const truePositive = held.filter(
      (d) => d.expected && rows.some((r) => r.meeting === d.id && r[mode] === d.expected),
    ).length;
    const falsePositive = held.length - truePositive;
    console.log(JSON.stringify({ mode, correct, reversed, wrong, background, truePositive, falsePositive }));
    if (mode === 'direct' && (correct !== positives.length || background || wrong || falsePositive))
      process.exitCode = 1;
  }
}
void check();
