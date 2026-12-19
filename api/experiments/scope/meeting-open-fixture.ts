import { z } from 'zod';

// Fictional archive. No repository, DB, CLI or network access. Expose prompts only.
const origins: [number, string][] = [
  [42, '场馆的顶棚开合机构改造。负责轨道噪声、限位以及整套改造的质保。'],
  [14, '展厅应急柜检修。只管箱门锁、铰链和封条。'],
  [34, '升级码头潮位预测系统。按退潮时刻预报的误差验收。'],
  [18, '温室的补光灯试制。按幼苗伸长量比较不同色温，含灯板返工。'],
  [55, '夜游船的音频服务。结算普通话导览词配音、降噪和投放。'],
  [11, '码头引桥的载荷复核。做静载试验、桥墩沉降观测，汇总后交三维位移图。'],
  [62, '展厅常设厅的音频服务，承接普通话导览、方言导览和无障碍版验收。'],
  [39, '更换温室通风轨道，只测开启速度和噪声。'],
  [24, '码头浮桥的载荷复核。做静载试验，交接缝宽度图和船靠泊后的回弹曲线。'],
  [27, '场馆的巡演灯架改造。负责吊点、滑轮、脱钩保护和整套灯架的质保。'],
  [31, '展厅应急补光灯采购。只按断电后持续点亮时间验收。'],
  [46, '夜游船检修，做跳板静载试验、舱门锁更换和接缝检测。'],
  [53, '引桥景观导览录制。普通话音轨做降噪，方言音轨由外包配音。'],
  [29, '顶棚下的灯板采购，只管色温和闭馆后应急照明。'],
  [38, '温室育苗设备租赁，发芽率和浇灌控制分开验收。'],
  [67, '改造旧戏院的配重滑轮。验收看顶棚下噪声，不涉及巡演。'],
];
const events: [number, string][] = [
  [81, '今天起，桥墩那单只把三维图制作和出图返工交给预测退潮的那单结算，原始点位的观测和复测照旧。'],
  [82, '有人提议把苗床用的灯板返工并到浮桥静载那笔，表决未通过。'],
  [83, '巡演这次将防止意外脱钩那部分的质保单独转给屋面开合机构那一笔，吊点检查和滑轮质保留在原单。'],
  [84, '常设厅的无障碍版将在船上试听，借场地不改变验收方。'],
  [85, '夜游船讲解的普通话音轨以前由阿禾跟，现在改小冬跟。结算合同未变。'],
  [86, '场馆屋顶限位测试改用低速档。旧记录保留，费用仍走原单。'],
];
const questions = [
  '桥墩那些点画成立体图时坐标轴标反了。补开单据，只收今天重画的钱。',
  '靠岸后弹回原状那段曲线还得给一份，明天和缝宽图一起发。',
  '灯板退回重做，拿回后再量一次幼苗长高多少。',
  '流动剧组的钩子会自己松开，今天报的仅是这部分保修。',
  '今天重测桥墩下沉了几毫米，不收制图钱。',
  '小冬让人把水上夜班的普通话讲解底噪再去一遍。',
  '这张保修单是巡演用的轮子卡死了，不含安全钩。',
  '借船试播的无障碍版本请尽快验收。',
  '供应商说灯板要加急，不清楚哪一批。',
  '阿禾发来两段普通话录音要消噪，没说哪个场地。',
  '另行新签的委托专门测高架桥隔音屏，独立立项。',
  '三笔静载试验今天开联合复盘会，没有说由哪一笔承担。',
];
const expected = [
  [34, 11, 81],
  [24, 24, 0],
  [18, 18, 0],
  [42, 27, 83],
  [11, 11, 0],
  [55, 55, 0],
  [27, 27, 0],
  [62, 62, 0],
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];
const seed = z
  .number()
  .int()
  .refine((n) => n === 0 || origins.some(([id]) => id === n));
const event = z
  .number()
  .int()
  .refine((n) => n === 0 || events.some(([id]) => id === n));
const index = z
  .array(z.tuple([event, seed, seed]))
  .length(events.length)
  .refine((rows) => events.every(([id]) => rows.some((r) => r[0] === id)));
const response = z
  .array(z.tuple([z.number().int().min(1).max(questions.length), seed, seed, event]))
  .length(questions.length)
  .refine((rows) => new Set(rows.map((r) => r[0])).size === questions.length);
// The alternate world has identical pointer triples. The affected part
// changes, so the original event text is necessary to decide the owner.
export function openFixture(reverse = false, alternate = false) {
  const changes = events.map(([id, body]) => {
    if (alternate && id === 81)
      return [id, '今天起，桥墩那单只把原始点位观测和复测交给预测退潮的那单结算，三维图制作和出图返工照旧。'];
    if (alternate && id === 83)
      return [id, '巡演这次将滑轮质保单独转给屋面开合机构那一笔，吊点检查和防止意外脱钩的质保留在原单。'];
    return [id, body];
  });
  const key = expected.slice();
  if (alternate) {
    key[0] = [11, 11, 0];
    key[3] = [27, 27, 0];
    key[4] = [34, 11, 81];
    key[6] = [42, 27, 83];
  }
  const order = <T>(a: T[]) => (reverse ? [...a].reverse() : a);
  const archive = { 第一期独立委托: order(origins), 第二期变更: changes };
  const intro = '虚构剧社的全部档案，主管和供应商共用。每行首列为记录号。';
  return {
    write:
      intro +
      '在看到任何新问题前，按变更登记原委托和实际接收方。未实际转出时两项都填原委托。只输出六行组成的 JSON 数组，每行为[变更号,原委托号,实际接收委托号]。' +
      JSON.stringify(archive),
    quiz(memory?: unknown) {
      return (
        intro +
        '逐条判断第三期无标题会议。找出事项最初来源和现在唯一负责费用的委托。不足、新业务或多单共同复盘全填0。工作索引若存在仅供参考，以原始事件为准。只输出12行的JSON数组，每行[题号,现负责委托号,原委托号,生效转单号]，无实际转单最后一列填0。' +
        JSON.stringify({
          ...archive,
          工作索引: memory === undefined ? undefined : index.parse(memory),
          第三期: order(questions.map((s, i) => [i + 1, s])),
        })
      );
    },
    score(raw: unknown) {
      const result = { origin: 0, owner: 0, proved: 0, conflict: 0, abstain: 0, falseLink: 0 };
      for (const [id, now, from, change] of response.parse(raw)) {
        const [owner, source, transfer] = key[id - 1];
        if (!owner) {
          if (now || from || change) result.falseLink++;
          continue;
        }
        if (from === source) result.origin++;
        if (now === owner) result.owner++;
        else if (!now) result.abstain++;
        else result.conflict++;
        if (now === owner && from === source && change === transfer) result.proved++;
      }
      return result;
    },
  };
}
