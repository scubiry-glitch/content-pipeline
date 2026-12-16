// Synthetic controls for the offline reviewer, independent of retrieval.
// Scores are reported in aggregate. No production input or database is used.
import { localEvidenceJudge } from './scope-judgment.js';
const cases = [
  ['青岚改造', '青岚改造本周提交泵站水压测试报告。', '青岚改造进入泵站验收，复核上周提交的水压测试报告。'],
  [
    '海棠调度',
    '海棠调度完成第一版班表接口并交付港区。',
    '港区已收到海棠调度第一版班表接口，明天验收该接口。',
  ],
  ['锦石扩建', '锦石扩建承诺周五交变电站测量图。', '锦石扩建上次承诺的变电站测量图已经签收，按图施工。'],
  ['碧池修复', '碧池修复第一期排水验收安排在周一。', '碧池修复一期排水通过周一验收，继续第二期清淤。'],
  [
    '+',
    '柳湾三号桥桥墩检测委托给蓝河公司，编号L17。',
    '蓝河公司交回了委托编号L17的柳湾三号桥检测报告，今天复审。',
  ],
  ['+', '确定北仓的温控方案由蒋工周二提交，单号N35。', '蒋工周二已提交单号N35的北仓温控方案，周四安排联调。'],
  ['-', '南江机房改造委托蓝河公司做消防验收。', '北江厂房改造委托蓝河公司做消防验收。'],
  ['-', '甲方委托我们检验甲区水泵，合同K01。', '乙方另行委托检验乙区水泵，独立合同K02。'],
  ['-', '明天青岚改造启动泵站设备更换。', '参照青岚改造的案例，我们本次只给北川做报价。'],
  ['-', '运维部本周给新港集团开发库存报表。', '运维部本周给新港集团培训校招面试官。'],
  ['-', '青禾委托开发新的报销平台。', '青禾报销平台仅作为参考，确定采购新办公设备。'],
  ['-', '将本月项目报告发给部门负责人。', '下周将项目进度表交给部门负责人。'],
  ['-', '签订风场技术咨询合同，单号C61。', '另一个风场单独签订技术咨询合同，单号C64。'],
  ['-', '月报由小郑周五负责汇总。', '交给小郑处理客户月报，客户和业务待确认。'],
];
async function main() {
  const root = process.argv[2];
  if (!root) throw Error('offline model required');
  const evidence = cases.map(([, a, b]) => [a, b].map((t) => ({ 目标: t, 行动: [[t, t]] })));
  const decisions = await localEvidenceJudge(root, evidence, 'form-project');
  const names = await localEvidenceJudge(root, evidence, 'name-project');
  const counts = {
    positives: 0,
    accepted: 0,
    negatives: 0,
    falseAccept: 0,
    named: 0,
    exact: 0,
    falseName: 0,
  };
  cases.forEach(([expected], i) => {
    if (expected === '-') {
      counts.negatives++;
      if (decisions[i] === 'A') counts.falseAccept++;
    } else {
      counts.positives++;
      if (decisions[i] === 'A') counts.accepted++;
    }
    if (expected.length > 1) {
      counts.named++;
      if (names[i] === expected) counts.exact++;
    } else if (names[i] !== '0') counts.falseName++;
  });
  console.log(JSON.stringify(counts));
}
main().catch(() => {
  console.error('synthetic check failed');
  process.exitCode = 1;
});
