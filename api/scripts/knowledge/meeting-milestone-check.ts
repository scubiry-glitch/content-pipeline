// Synthetic pairs only. Check local model behavior before interpreting historical evidence.
import { localEvidenceJudge } from './scope-judgment.js';
const cases = [
  ['P', '编制泵站压力报告', '周三要把泵站压力报告做出来', '提交泵站压力报告', '上周要的泵站压力报告已提交'],
  ['P', '交付图纸', '明早交付北门图纸', '签收图纸', '昨天交付的北门图纸已签收'],
  ['P', '修复横屏故障', '横屏故障本周修复', '验证修复', '上周的横屏故障已经修复，复测通过'],
  ['H', '核对库房库存', '小王负责库房盘点', '接手库存核对', '上周小王的库房盘点已移交给小李接手'],
  [
    'R',
    '编制泵站压力报告',
    '周三要把泵站压力报告做出来',
    '计划编写压力报告',
    '泵站压力报告还是计划周三做，尚未动笔',
  ],
  ['N', '交付图纸', '明早交付北门图纸', '签收图纸', '昨天交付的南门图纸已签收'],
  ['N', '修复横屏故障', '横屏故障本周修复', '验证修复', '另一款软件的横屏故障已修复'],
  ['N', '核对库房库存', '小王负责库房盘点', '整理清单', '小李负责办公室清单'],
  ['N', '提交报告', '要提交配电房巡查报告', '验收报告', '如果将来提交配电房巡查报告，验收怎么办'],
  ['N', '安排巡检', '安排北区设备巡检', '提交巡检单', '别把去年提交的北区巡检单当成这次的'],
] as const;
async function main() {
  if (!process.argv[2]) throw Error('offline model directory required');
  const answers = await localEvidenceJudge(
    process.argv[2],
    cases.map(([, a, b, c, d]) => ({
      前次: { 行动: a, 原话: b },
      后次: { 行动: c, 原话: d },
    })),
    'milestone',
  );
  const positive = (label: string) => label === 'P' || label === 'H';
  const count = (f: (label: string, answer: string) => boolean) =>
    cases.filter(([label], i) => f(label, answers[i])).length;
  console.log(
    JSON.stringify({
      total: cases.length,
      exact: count((l, a) => l === a),
      positive: count(positive),
      correctPositive: count((l, a) => positive(l) && a === l),
      falsePositive: count((l, a) => !positive(l) && positive(a)),
    }),
  );
}
void main();
