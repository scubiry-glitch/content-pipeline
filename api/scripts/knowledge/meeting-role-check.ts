// Synthetic, entirely local direction and abstention controls.
import { localEvidenceJudge } from './scope-judgment.js';
import { verifyRoles } from '../../src/modules/meeting-notes/scope/commissionRoles.js';
const samples = [
  ['委', '周五完成库房改造设计。', '青石公司委托我们设计库房改造方案。'],
  ['委', '接受青石公司的委托制作展板。', '青石公司请我们制作展板，下周交付。'],
  ['委', '按订单生产阀门。', '青石公司已向我们订购一批阀门。'],
  ['收', '向青石公司递交勘察报告。', '明早我们把勘察报告送到青石公司。'],
  ['收', '交付新的发货清单。', '青石公司本周将收到我们寄来的发货清单。'],
  ['收', '给青石公司开通查询权限。', '我们明天为青石公司开通查询权限。'],
  ['验', '由青石公司验收改造结果。', '周五请青石公司来现场验收改造工程。'],
  ['验', '交由青石公司终审宣传稿。', '青石公司已经确定负责宣传稿的最终审批。'],
  ['验', '完成样机的验收。', '青石公司会逐项核验样机并签署验收单。'],
  ['供', '收到青石公司提供的模具后装配。', '青石公司明天把模具运过来。'],
  ['供', '青石公司承担外墙修复。', '已经定了，青石公司来修外墙。'],
  ['供', '安排展台搭建。', '青石公司负责搭建这次的展台。'],
  ['0', '下周更新库存表。', '青石公司去年更新过库存表。'],
  ['0', '搭建会场展台。', '我们在青石公司隔壁搭建会场展台。'],
  ['0', '修订维修方案。', '是否请青石公司维修还需要讨论。'],
  ['0', '制作新的报价单。', '制作报价单时可以参考青石公司的模板。'],
  ['0', '验收变电设备。', '青石公司来参加培训，不负责设备验收。'],
  ['0', '给其他客户送货。', '青石公司曾经为这批货物提供运输服务。'],
  ['0', '完成消防验收。', '青石公司委托我们设计食堂菜单。'],
  ['0', '签订采购协议。', '青石公司未入选供应商名单。'],
];
const independent = [
  ['委', '开发高压阀门检测工具。', '昨天签约了，青石公司把高压阀门检测工具开发委托给我们。'],
  ['委', '准备导览手册印制。', '青石公司已订购导览手册一千本，请我们负责印制。'],
  ['收', '本周交付施工进度表。', '施工进度表周四交给青石公司。'],
  ['收', '将年度分析简报发送至青石公司。', '明天我们把年度分析简报发送给青石公司。'],
  ['验', '确认检测报告最终审批。', '青石公司负责最终审批检测报告。'],
  ['验', '定下了机房设备验收时间。', '青石公司定于本周六验收机房设备。'],
  ['供', '安排屋顶漏水修补工作。', '青石公司下周过来修补屋顶漏水。'],
  ['供', '签订样本寄送协议。', '青石公司负责寄送样本，协议今天签。'],
  ['0', '开通食堂系统。', '青石公司的食堂系统只供参考，不能直接用。'],
  ['0', '准备装修方案。', '青石公司并不接收这个装修方案。'],
  ['0', '完成样品标签加工。', '青石公司这里是以前的客户，这批样品标签给别人。'],
  ['0', '联系工程验收单位。', '青石公司能不能验收这项工程，下次再定。'],
  ['0', '提交年终报表。', '青石公司已经收到去年寄出的报表。'],
  ['0', '本次检修办公区照明。', '青石公司负责的是厂房照明的检修。'],
];
const root = process.argv[2];
if (!root) throw Error('local judge required');
async function check(samples: string[][]) {
  const cases = samples.map(([, 行动, 原话]) => ({ 行动, 原话 }));
  const answers = await verifyRoles(cases, (rows, mode) => localEvidenceJudge(root, rows, mode));
  let correct = 0,
    wrong = 0,
    background = 0,
    miss = 0;
  const counts = Object.fromEntries(['委', '收', '验', '供'].map((k) => [k, 0]));
  answers.forEach((role, i) => {
    const expected = samples[i][0];
    if (role === expected) {
      correct++;
      counts[role]++;
    } else if (!role) {
      if (expected !== '0') miss++;
    } else if (expected === '0') background++;
    else wrong++;
  });
  console.log(JSON.stringify({ correct, wrong, background, miss, counts }));
  if (wrong || background || Object.values(counts).some((n) => !n)) process.exitCode = 1;
}
void check(samples).then(() => check(independent));
