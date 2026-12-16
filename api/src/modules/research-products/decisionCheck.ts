import { benchmarks } from './benchmark.js';
import type { Concern } from './concerns.js';

// Local review prompts only. Never append these to the approved public query.
const checks = new Map<string, string>([
  ['饭卡支付', '若补贴退出后活跃和留存回到原水平，暂停扩大补贴，先验证支付便利性的贡献。'],
  ['财政工资代发', '若公开准入文件对账户类型或支付路径另有限制，先复核资格，再决定是否投入。'],
  ['代发拓客', '若留存收益不足以覆盖切换成本，缩小拓客试点。'],
  ['代发业务', '若有效户数增加而持续入账率和留存未改善，重新评估按户数考核的做法。'],
  ['场景卡', '若扣除权益成本后同客群留存没有提升，暂缓扩大场景卡发行。'],
  ['审批质量', '若同客群通过率提高后同期放款的逾期率也上升，先分渠道复核风险，再调整准入。'],
  ['消费贷经营', '若计入获客成本和信用损失后自营收益未提高，重新评估渠道切换速度。'],
  ['客户经理产能', '若剔除存量客户分配差异后人均新增贡献未提高，先缩小投入试点。'],
  ['风险评级', '若调整评级后适当性投诉上升，先复核风险匹配，再评估留存。'],
  ['公募费率', '若剔除规模变化后代销收入降幅消失，重新核对费率影响。'],
  ['商务卡获客', '若企业签约增长但员工活跃账户未增加，改用活跃转化成本评估拓展。'],
  ['信用卡经营', '若活跃提升未覆盖新增风险成本，暂缓扩大激励。'],
  ['存款经营', '若降息节约不足以抵消流失后的替代融资成本，复核定价。'],
  ['绩效考核', '若短期达标率提高但跨部门交付变慢，重新评估考核权重。'],
]);

export function decisionCheck(c: Concern, timezone: string) {
  const latest = new Date(c.sources[0].occurred).toLocaleDateString('sv-SE', { timeZone: timezone });
  const whyNow = c.kind === '内部热点'
    ? '近 7 天有 ' + c.sources.length + ' 份独立记录涉及同一决策，最近一次在 ' + latest
    : latest + (c.kind === '内部矛盾' ? ' 的记录中有两种判断，需核对双方依据' : ' 的记录仍有待核对的决策问题');
  const condition = benchmarks.find(b=>b.subject===c.subject)?.reconsider ?? checks.get(c.subject) ??
    '若可比案例计入全部成本后没有净收益，缩小试点并复核原假设。';
  const reconsider = c.kind === '内部矛盾'
    ? '先核对产品、渠道、客群与时期，口径不同则分开判断。' + condition
    : condition;
  return { whyNow, reconsider };
}
