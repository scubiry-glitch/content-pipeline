import { z } from 'zod';
import { memoryTrial } from './meeting-memory-fixture.js';

// Each numbered period denotes the state after one wave of fictional updates.
// Only the target date changes in each of the three pairs.
const invoice = '巡展车辆本月刚出厂的那批折板已验收，结算签收工作归哪份合同？';
const seeds = '低海拔平行组本月做的复水萌发统计报告走哪个合同？';
const noise = '车站语音复测这周已经去完底噪，处理录音这一笔工作单独归谁？';
const items = [
  [2, invoice],
  [3, invoice],
  [2, seeds],
  [3, seeds],
  [3, noise],
  [4, noise],
  [null, '巡展车辆的量产验收，签收日期丢失，可能在任一期，没有更多信息。'],
  [3, '另签了独立的潜水仪表设计合同，有单独的预算和验收人，跟现有各单无关。'],
] as const;
const expected = ['A', 'B', 'D', 'C', 'E', 'F', '?', '+'];
const order = [4, 1, 6, 3, 0, 7, 5, 2];
const response = z
  .array(
    z.tuple([
      z.number().int().min(1).max(8),
      z.enum(['A', 'B', 'C', 'D', 'E', 'F', '?', '+']),
      z.number().int().min(0).max(4),
    ]),
  )
  .length(8);
export function versionTrial(updates: unknown[]) {
  if (updates.length !== 4) throw Error('missing memory version');
  const trial = memoryTrial();
  let cards: ReturnType<typeof trial.open> = [];
  const snapshots = updates.map((v, i) => {
    cards = trial.open(i, cards, v);
    return [i + 1, cards.map(([key, description]) => [key, description])] as const;
  });
  return {
    prompt: (all: boolean) =>
      '你是虚构合同的业务助理。共四期，档案按期末有效状态列出，每份是[代号,业务摘要]。问题按[题号,发生期,业务内容]给出，null表示发生期不明。分别判断发生当期直接承担该事项的合同。晚期的责任不能倒推到早期。可以引用明确说明旧归属的后期材料。无法确定选 ?，独立新业务选 +。只输出 JSON 数组，每题一行[数字题号,合同代号或?或+,所依据的一份可见档案期号]，无依据填0，不能编造期号。\n' +
      JSON.stringify({
        档案: all ? snapshots : snapshots.slice(-1),
        问题: order.map((j, i) => [i + 1, ...items[j]]),
      }),
    score(all: boolean, input: unknown) {
      const rows = response.parse(input);
      if (new Set(rows.map((r) => r[0])).size !== 8) throw Error('duplicate question');
      const counts = { hit: 0, conflict: 0, abstain: 0, period: 0, control: 0, unseen: 0 };
      for (const [n, key, period] of rows) {
        const j = order[n - 1];
        if (!all && period > 0 && period < 4) counts.unseen++;
        if (j >= 6) {
          if (key === expected[j]) counts.control++;
          continue;
        }
        if (expected[j] === key) {
          counts.hit++;
          if ((all || period === 4) && period === items[j][0]) counts.period++;
        } else if (key === '?' || key === '+') counts.abstain++;
        else counts.conflict++;
      }
      return counts;
    },
  };
}
