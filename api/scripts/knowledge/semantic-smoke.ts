// Model smoke test with fictional examples only. No database required.
import { encodeLocal } from './localEncoder.js';
const cases = [
  [
    '病人等了几小时还没轮到看医生，应重新安排挂号顺序',
    '门诊排队太久，优化预约分诊流程',
    '医生参加学术年会，报销车票',
  ],
  ['风雨导致庄稼歉收，种植户需要补偿', '农业保险对受灾农田核定赔付金额', '种植户学习无人机的操作技巧'],
  ['孩子们放学后无人照料，家长下班太晚', '小学生课后托管延长到傍晚六点', '孩子们参加校园田径比赛'],
  ['电动车跑不了多远就得找插座', '提升动力电池续航并完善充电网络', '电动车停放位置需要重新划线'],
];
async function main() {
  const batch = await encodeLocal(process.argv[2], cases.flat());
  const similarity = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);
  const wins = cases.filter((_, i) => {
    const [anchor, related, other] = batch.slice(i * 3, i * 3 + 3).map((v) => v[0]);
    const margin = similarity(anchor, related) - similarity(anchor, other);
    console.log({ example: i + 1, margin });
    return margin > 0;
  }).length;
  console.log({ wins, total: cases.length });
  if (wins !== cases.length) process.exitCode = 1;
}
main().catch(() => {
  console.error('本地编码器不可用');
  process.exitCode = 1;
});
