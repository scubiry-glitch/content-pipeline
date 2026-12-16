// Offline adversarial cases only. No database or meeting data.
import { localEvidenceJudge } from './scope-judgment.js';

const pairs = [
  [
    '安排样机交付',
    '云桥科技负责组装样机，周五将首批样机交付给我们。',
    '按云桥科技的样机做尺寸对比，样机由内部工厂组装。',
  ],
  [
    '改造北区仓库',
    '确认由云桥科技承建北区仓库，已签约，周一进场。',
    '云桥科技曾参与南区仓库，本次北区仓库由瑞和承建。',
  ],
  [
    '完成年度验收',
    '云桥科技验收人员周五到场，交付组须向云桥科技移交测试报告。',
    '把云桥科技公开发布的验收规范用作样板，由团队独立验收。',
  ],
  [
    '落实门店培训',
    '确定给云桥科技的门店做售后培训，由讲师周一向他们授课。',
    '培训用云桥科技开发的视频软件播放课件，培训由本公司独立负责。',
  ],
  [
    '确定采购渠道',
    '向云桥科技直接采购设备，负责人本周向该公司下单。',
    '云桥科技报价太高，已决定改向东河采购。',
  ],
  [
    '调整接口',
    '云桥科技已接下接口改造任务，承诺十日内交付。',
    '调整内部接口以兼容云桥科技的开源工具，由我们单独开发。',
  ],
];
const cases = pairs.flatMap(([目标, yes, no]) =>
  [yes, no].map((原文) => ({ 机构: '云桥科技', 目标, 事项: [['决策', 原文]], 原文 })),
);
async function main() {
  const root = process.argv[2];
  if (!root) throw Error('Expected offline model directory');
  const labels = await localEvidenceJudge(root, cases, true);
  const active = labels.map((x) => x === 'A' || x === 'B');
  console.log(
    JSON.stringify({
      pairs: pairs.length,
      acceptedActive: active.filter((x, i) => x && i % 2 === 0).length,
      acceptedBackground: active.filter((x, i) => x && i % 2 === 1).length,
      uncertain: labels.filter((x) => !['A', 'B', 'C'].includes(x)).length,
    }),
  );
}
void main().catch(() => {
  console.error('Offline role evaluation failed');
  process.exitCode = 1;
});
