// 固定的陌生业务对照。每行前两项追踪同一问题，第三项共享背景但属于另一项交付。
import { encodeIssues } from '../../src/modules/content-library/storylines/issueEncoder.js';
import { matchIssues } from '../../src/modules/content-library/storylines/issueGrouping.js';
import { assembleIssues, type LineFact } from '../../src/modules/content-library/storylines/issues.js';
const cases = [
  ['山区校车冬季停运时谁接送学生？', '冬季校车停运后由家长轮班接送', '山区校车冬季保养费用谁审批？'],
  ['保温箱内温度超标的药品能否继续配送？', '途中超温的药品应封存并停止发货', '保温箱采购价格是否超出预算？'],
  ['展柜出现裂缝，维修费用谁来承担？', '承包方承担展柜裂缝的维修费用', '展柜灯具亮度需要调整'],
  ['船票退改手续费是否下调？', '降低旅客改签和退票的扣款', '船票实名信息有误怎么办？'],
  ['冷库夜间报警由谁接听？', '安排值班员负责冷库夜间报警响应', '冷库夜间用电如何计价？'],
  ['文物归还前是否需要重新鉴定？', '归还藏品时请专家复核真伪', '文物归还仪式在哪举行？'],
  ['海岛码头施工期间如何运输蔬菜？', '码头封闭施工时改用小船配送蔬菜', '码头施工项目的安全验收标准'],
  ['试飞数据保存多长时间？', '试飞数据至少留存三年', '试飞数据的访问权限由谁审批？'],
];
// 归组策略冻结后增加，单列报告，不用于调阈值。
const heldOut = [
  ['场馆夜间清洁是否要外包？', '夜间清洁改由专业保洁公司负责', '场馆夜间巡逻增加两人'],
  ['游客取消预订后多久能拿到押金？', '撤销预约后保证金原路退还需五天', '游客预订时须上传哪些证件？'],
  ['电池回收时如何核定残值？', '回收电池按剩余容量核定残值', '电池回收站如何选址？'],
  ['教材加印多少本合适？', '本轮教科书再版三千册', '教材封面要不要换配色？'],
  ['展馆漏水修复由谁出钱？', '物业承担展馆漏水的维修费用', '展馆漏水期间临时闭馆吗？'],
  ['设备进场前是否强制购买意外险？', '机械入场必须投保人身意外保险', '设备进场前需要完成除尘吗？'],
  ['合唱团能否提前一周排练？', '合唱团第一次排练往前调七天', '合唱团需要几套服装？'],
  ['临时车位是否能按小时付费？', '临时车位改用按小时计费', '临时车位如何划线？'],
];
async function run(root: string, cases: string[][], kind: string) {
  const { mode, vectors } = await encodeIssues('fiction', root, cases.flat());
  if (root && mode !== 'local') throw Error('encoder unavailable');
  let hit = 0,
    wrong = 0;
  for (const texts of cases) {
    const facts: LineFact[] = texts.map((text, i) => ({
      text,
      id: String(i),
      meetingId: String(i),
      kind: i === 1 ? 'decision' : 'question',
      at: null,
    }));
    const matcher = matchIssues(
      facts,
      new Map(facts.map((f) => [f.kind + ':' + f.id, { vector: vectors.get(f.text) }])),
    );
    const groups = matcher.group(assembleIssues(facts, matcher.boundary));
    for (const g of groups) {
      const ids = g.facts.flatMap((f) => f.sources.map((s) => s.id));
      if (ids.includes('0') && ids.includes('1')) hit++;
      if (ids.includes('2') && ids.length > 1) wrong++;
    }
  }
  console.log(JSON.stringify({ mode, kind, cases: cases.length, hit, wrong }));
}
(async () => {
  for (const root of ['', ...process.argv.slice(2)]) {
    await run(root, cases, 'development');
    await run(root, heldOut, 'holdout');
  }
})().catch(() => {
  console.error('离线编码未通过');
  process.exitCode = 1;
});
