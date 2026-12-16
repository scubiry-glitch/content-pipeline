// Offline adversarial cases only. No database or meeting data.
import { readDelivery } from '../../src/modules/meeting-notes/scope/deliveryEvidence.js';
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
const independent = [
  ['林澜建设', '林澜建设负责修复屋顶漏水，下周完工。', '林澜建设未中标，屋顶修复由长江建筑负责。'],
  ['青叶工坊', '设计部周四给青叶工坊交付包装图纸。', '设计部参考青叶工坊旧图纸，另画包装图纸。'],
  ['星芒印务', '星芒印务已经签约承印活动手册。', '星芒印务曾承印活动手册，今年由内部制作。'],
  ['溪谷医院', '北方团队为溪谷医院提供网络维护。', '以溪谷医院的案例作参考，北方团队负责网络维护。'],
  ['海舟物流', '海舟物流承诺周一运送机柜。', '使用海舟物流的查询工具，司机自行运送机柜。'],
  ['安禾书店', '出版社向安禾书店配送新书。', '出版社考虑过安禾书店，最终只给学校配送新书。'],
];
async function probe(root: string, rows: string[][]) {
  const actions = rows.flatMap(([, yes, no]) => [yes, no]);
  const results = await localEvidenceJudge(root, actions, 'delivery');
  const passed = actions.map((t, i) => !!readDelivery(t, t, rows[Math.floor(i / 2)][0], results[i], []));
  return {
    pairs: rows.length,
    acceptedActive: passed.filter((x, i) => x && i % 2 === 0).length,
    acceptedBackground: passed.filter((x, i) => x && i % 2 === 1).length,
  };
}
async function main() {
  const root = process.argv[2];
  if (!root) throw Error('Expected offline model directory');
  const labels = await localEvidenceJudge(root, cases, true);
  const active = labels.map((x) => x === 'A' || x === 'B');
  console.log(
    JSON.stringify({
      delivery: await probe(
        root,
        pairs.map(([, yes, no]) => ['云桥科技', yes, no]),
      ),
      independent: await probe(root, independent),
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
