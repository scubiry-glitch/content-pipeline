// Invented examples for the offline role check, with no workspace dependencies.
import { localEvidenceJudge } from './scope-judgment.js';

const controls = [
  [true, '水泵连续运行四十八小时无漏水方可验收', '这批水泵要连续运行四十八小时不漏水我们才验收'],
  [true, '验收要求全部光缆损耗低于两分贝', '光缆损耗必须都在两分贝以下才能验收'],
  [true, '清单由仓储和质检双方签字才算交付', '仓储和质检要在清单上都签字，这样才算交付'],
  [true, '发票核销条件为金额与流水逐笔一致', '金额和流水需一笔一笔对上才能核销发票'],
  [false, '周二提交光缆检测报告', '周二把光缆检测报告交给我'],
  [false, '水泵采购预算十万元', '采购水泵预算只批了十万元'],
  [false, '安排库房验收', '库房验收下周安排一下'],
  [false, '确认防水工程已验收', '上个月防水工程已经通过验收'],
  [false, '清单双方签字方可交付', '双方要不要在清单上签字还没定'],
  [false, '发票须逐笔核销', '发票逐笔核销是其他部门的规定，我们没有这个要求'],
] as const;
// Added after fixing the four-way prompt. Keep these separate from development cases.
const additional = [
  [true, '每笔退款须在对账单中找到对应原单才可放款', '找不到原单的退款不放款，必须逐笔核对对账单。'],
  [true, '变更发布前要求全量回归无严重缺陷', '全量回归里面只要还有严重缺陷就不允许发布变更。'],
  [
    true,
    '纸箱抽检破损率不超过百分之三才可入库',
    '纸箱破损率超过百分之三，即使一批里只抽查了一部分，也拒绝入库。',
  ],
  [true, '授权书加盖双方公章才生效', '这份授权书要双方法人单位都盖公章才有效。'],
  [false, '周五完成对账单核对', '对账单周五要核对完。'],
  [false, '本月退款数量低于上月', '这个月的退款数量比上个月少，挺好的。'],
  [false, '发布前清空所有严重缺陷', '是否要求发布前清空严重缺陷还需走评审程序。'],
  [false, '完成数据迁移', '昨天全部迁移完成，数据也都核对过了。'],
  [false, '预计抽检五十箱', '明天计划先抽检五十箱看看。'],
  [false, '沟通授权书签章', '新同事下周会来介绍授权书签章的流程。'],
] as const;
async function main() {
  const cases = [...controls, ...additional];
  if (!process.argv[2]) throw Error('offline model directory required');
  const letters = await localEvidenceJudge(
    process.argv[2],
    cases.map(([, 决定, 原话]) => ({ 决定, 原话 })),
    'criterion',
  );
  const quotes = await localEvidenceJudge(
    process.argv[2],
    cases.map(([, , 原话]) => ({ 原话 })),
    'criterion-quote',
  );
  const report = (development: boolean) => {
    const count = (truth: boolean, selected = false) =>
      cases.filter(
        ([v], i) =>
          i < controls.length === development &&
          v === truth &&
          (!selected || (letters[i] === 'Y' && quotes[i] === 'C')),
      ).length;
    return {
      positive: count(true),
      hit: count(true, true),
      negative: count(false),
      falsePositive: count(false, true),
    };
  };
  console.log(JSON.stringify({ development: report(true), additional: report(false) }));
}
void main();
