// Standalone, synthetic controls. Run with tsx from api/ and an offline judge root.
import { spokenParties } from '../../src/modules/meeting-notes/scope/spokenParties.js';
import { localEvidenceJudge } from './scope-judgment.js';
const root = process.argv[2];
if (!root) throw new Error('offline model directory required');
const samples = [
  ['A', '宁江商贸确认明天下午送到装配工具。', '后天宁江商贸再把检测仪送来。'],
  ['B', '下周向南泉电力提交变压器检测报告。', '明早发给南泉电力的是变压器的检修日程。'],
  ['A', '这次古城文创负责印刷全部灯箱海报。', '古城文创还要负责路演海报的设计。'],
  ['B', '我们今天为湖湾食品搭建分拣流水线。', '下月我们给湖湾食品交付流水线。'],
  ['A', '周五松岭工程派人检修蓄水池。', '松岭工程明天来清洗蓄水池。'],
  ['B', '这周我们负责给通泽医药开发库存模块。', '下周我们要把库存模块交付给通泽医药。'],
  ['0', '讨论地点在宁江商贸旁边的酒店。', '到宁江商贸路口左转就行。'],
  ['0', '南泉电力还没决定是否接受检测报告。', '究竟要不要把报告给南泉电力还得讨论。'],
  ['0', '去年古城文创负责设计了灯箱海报。', '上次也是古城文创印刷的灯箱海报。'],
  ['0', '我们在看湖湾食品的分拣流水线照片。', '想要看一看湖湾食品的流水线做成什么样。'],
  ['0', '松岭工程最早做过蓄水池检修。', '这次检修不由松岭工程负责。'],
  ['0', '通泽医药有人问过库存模块的价格。', '通泽医药还没有决定是否购买库存模块。'],
];
const names = ['宁江商贸', '南泉电力', '古城文创', '湖湾食品', '松岭工程', '通泽医药'];
const docs = samples.map(([, a, b], i) => ({
  id: String(i),
  workspace: 'w',
  title: '',
  when: '1',
  text: a + '\n\n' + b,
  goals: [],
  nodes: [],
  links: new Set<string>(),
}));
const scopes = names.map((name, id) => ({ id: String(id), kind: 'client' as const, status: 'active', name }));

async function check() {
  let reversed = 0;
  const { links, stats } = await spokenParties('w', docs, scopes, new Set(), [], async (cases) => {
    const answers = await localEvidenceJudge(root, cases, 'speech');
    cases.forEach((item, i) => {
      const expected = samples.find(([, sentence]) => sentence.startsWith(item.原话[0][1]))?.[0];
      if (expected && expected !== '0' && /^[AB]\|/.test(answers[i]) && expected !== answers[i][0])
        reversed++;
    });
    return answers;
  });
  const hits = links.filter(
    (l) => samples[Number(l.meeting)][0] !== '0' && Number(l.meeting) % names.length === Number(l.scope),
  ).length;
  const misses = samples.filter(([role]) => role !== '0').length - hits;
  const falseLinks = links.length - hits;
  console.log(JSON.stringify({ stats, hits, misses, falseLinks, reversed }));
  if (misses || falseLinks) process.exitCode = 1;
}
void check();
