import { z } from 'zod';

// Entirely fictional. No runtime records, identifiers or network access.
// Answers and minimal supporting event sets are never passed to the model.
const catalog = ['A 岚石', 'B 栖墨', 'C 杏舟', 'D 远螺', 'E 双汀', 'F 陶丘'];
const waves = [
  [
    '岚石由纸鹤社出资，委托泊星铺安装环线车站的折叠踏板。祝青负责。验收看满载轮椅能否自行上下车。样机封条是橙色。',
    '栖墨也由祝青和泊星铺负责，给纸鹤社的巡展车装同款折叠踏板。看展柜过门槛时是否晃动，也用橙色封条。两个合同独立。',
    '杏舟只做山地诊所的恒温药柜。鹿原厂给白桑交首批温度曲线，停电四小时后药瓶仍得在八度以内。编号为弦。',
    '远螺也用鹿原厂的柜体，白桑验收。存的是种子，考核复水发芽率，编号为笛。停电同样测四小时。',
    '双汀由纸鹤社安排白桑检查展馆语音导览。用六种方言的发音测试纠错率，不能拿铁路报站的准确率抵数。',
    '陶丘给环线车站更新报站服务，采购的是同一批语音模块，由祝青组织无障碍听辨验收。只测站名辨识。',
  ],
  [
    '正式决定把展车踏板的量产和批量验收从栖墨剥离，划入岚石签收。栖墨仍保留原型设计与样机测试。封条统一换成蓝色，祝青不变。',
    '白桑提议把所有柜子的温度曲线都交给远螺。会上明确否决了这项合并。',
    '诊所药柜的温度试验改由祝青组织，考核从四小时改为七小时，药品上限不变。合同归属不变。',
    '双汀的方言录音借给陶丘训练，借用不含验收任务。铁路站名听辨仍走原合同。',
    '山地种子的试验另开低海拔平行组，两组由同一合同支付。低海拔组只测浸水后有多少种子冒芽，内部叫青盘。',
    '泊星铺投标港口照明，尚未中标。没有动用现有合同。',
  ],
  [
    '撤销展车批量验收移交。展车量产批次签收回归栖墨。已完结批次不追溯，样机组保持不变。',
    '青盘组从远螺移交杏舟，白桑继续做发芽试验。高海拔组仍在原合同，这次交接不含柜体维修。',
    '铁路听辨的复测录音交双汀做去噪。从现在开始，音频去噪按双汀结算，站名辨识的最终验收仍归陶丘。',
    '有人建议恢复药品四小时考核，没有通过。弦组更名为松针，旧编号作废。',
    '站台踏板的轮椅测试调整为砂袋加载，橙色封条只作历史留样。环线的其它合同没有变化。',
    '方言纠错的供应商改成泊星铺，只换乙方，不变合同。',
  ],
  [
    '今天起，展车原型组的防滑试验单独拨给负责站台砂袋加载的那份合同，代号沉舟。原型的其余测试和量产批次都不跟着走。',
    '青盘改称苔灯。低海拔常规出芽统计留在原经费里。唯独浸水设备校准改由高海拔组的合同出钱。',
    '上周那份处理铁路底噪的工作包，今天正式交回给签收站名听辨的合同，包括后续返工。方言服务不动。',
    '建议把所有蓝色封条的任务并起来，举手表决未通过。',
    '第七小时测温的那一组暂时代管高山样本，试验、费用和验收权都没移交。',
    '展馆讲解另设手语翻译分支，挂到六种口音纠错的原合同，内部叫微光。',
  ],
];
const repeat = '从今天起新下线的展车踏板，这批批量签收由谁跟？红箱先封好。';
const sprout = '白桑要交青盘这一轮的出芽比例，请归档在当前负责合同里。';
const rail = '站名听辨的终验要补录两组，供应商借来的方言片子只作对照。';
const tests = [
  [
    '祝青让我们把满载轮椅推进车厢，再确认折板收起时能不能卡牢。',
    repeat,
    '停电试验做完了，药瓶温度超了半度，白桑让厂家重交曲线。',
    '柜子倒没坏，但泡过水后只有六成破土，复验要排在下周。',
    rail,
    '六套地方话各错了几个音？展馆要看修完后的数字。',
    '橙色的封条没了，祝青要二十张，没讲给哪一批。',
    '今天另签一份独立合同给河口灯塔换镜片，跟现有业务没有隶属。',
  ],
  [
    sprout,
    '展柜过门槛还是会晃，先把展车原型打回去，量产线不要动。',
    repeat,
    '祝青请厂家把第七个小时最后一瓶的记录补齐，仍以八度为界。',
    '语音模块借调后，展馆那六种口音的纠错验收谁接？',
    rail,
    '想借温度曲线当周报模板，今天没有决定用在哪一单。',
    '另行立项为海岛做鸟巢普查，独立预算、单独验收，今天正式启动。',
  ],
  [
    '低海拔那组已经换了合同，高山那一批泡水之后的新芽还没数完。',
    repeat,
    '今天单独对账站名录音的降噪费用，听辨终验不在本单。',
    rail,
    sprout,
    '松针第七个小时还是超过八度了，退给祝青重做。',
    '把沙袋按新口径放上站台的活动踏板，重新测一轮。',
    '泊星铺的同事请我问验收改到几号，只知道是纸鹤社委托的。',
  ],
  [
    '微光第一版的手势不太自然，这周末再录一遍。',
    '沉舟的摩擦系数不够，样车换了防滑垫再送。',
    '苔灯这次只报泡水机的校准费，别把试验人工算进来。',
    '铁路复测的嘶声还没去掉，今天重做，返工单记在哪边？',
    repeat,
    '苔灯低海拔组新一轮的出芽统计明天交，照旧走试验经费。',
    '我只找到了蓝色封条，谁的工单也看不清，暂时不知道哪一组。',
    '刚签下独立的渔港巡检委托，和此前所有合同都没有关系。',
  ],
  [
    '补录一张展车量产签收单。在第一次划转已经生效、撤销决定尚未作出时就结清了。按结清日入谁的账？',
    '补档低海拔平行组刚启动那次的发芽报告。当时还没有发生组别移交，走的哪份合同？',
    '这张票据来自铁路录音去噪刚被单列结算的那一周，在工作包交回之前。原来按谁结算？',
    '原型防滑试验曾在拆出去之前做过一轮，当时这笔样机测试费由谁出？',
    '低海拔组已移交，但浸水设备校准费尚未划给高山组的时候，白桑交的青盘出芽统计归谁？',
    '找到了旧编号弦的药瓶测温资料。那时停电只测四小时，哪个合同验收？',
    '有张展车量产批次的旧签收单，日期被水泡掉了，也不知道处在第几次划转。',
    '旧账上记的是一次另签的独立水库测深委托，确认不属于六份合同中的任何一份。',
  ],
];
type Key = [string, number[]];
const answers: Key[][] = [
  [
    ['A', [1]],
    ['B', [2]],
    ['C', [3]],
    ['D', [4]],
    ['F', [6]],
    ['E', [5]],
    ['?', []],
    ['+', []],
  ],
  [
    ['D', [4, 11]],
    ['B', [7]],
    ['A', [7]],
    ['C', [3, 9]],
    ['E', [5]],
    ['F', [6]],
    ['?', []],
    ['+', []],
  ],
  [
    ['D', [14]],
    ['B', [13]],
    ['E', [15]],
    ['F', [15]],
    ['C', [14]],
    ['C', [3, 9, 16]],
    ['A', [1, 17]],
    ['?', []],
  ],
  [
    ['E', [5, 24]],
    ['A', [17, 19]],
    ['D', [14, 20]],
    ['F', [15, 21]],
    ['B', [13]],
    ['C', [14, 20]],
    ['?', []],
    ['+', []],
  ],
  [
    ['A', [7]],
    ['D', [4, 11]],
    ['E', [15]],
    ['B', [2, 7]],
    ['C', [14]],
    ['C', [3]],
    ['?', []],
    ['+', []],
  ],
];
const refs = z.array(z.number().int().positive()).max(24);
const card = z.tuple([z.enum(['A', 'B', 'C', 'D', 'E', 'F']), z.string().min(1).max(120), refs]);
type Card = z.infer<typeof card>;
type Mode = 'blind' | 'history' | 'memory';
const response = z
  .array(
    z.tuple([
      z.union([
        z.number().int(),
        z
          .string()
          .regex(/^[1-8]$/)
          .transform(Number),
      ]),
      z.enum(['A', 'B', 'C', 'D', 'E', 'F', '?', '+']),
      refs,
    ]),
  )
  .length(8);
function ordered(raw: unknown) {
  const items = response.parse(raw).sort((a, b) => a[0] - b[0]);
  if (items.some(([id], i) => id !== i + 1)) throw Error('missing answer');
  return items;
}
export function memoryTrial() {
  const events = waves.flat().map((text, i) => [i + 1, text] as const);
  const history = (round: number) => events.slice(0, (round + 1) * 6);
  const evidence = (round: number, mode: Mode, cards: Card[]) =>
    mode === 'history' ? history(round) : mode === 'memory' ? cards : [];
  const known = (round: number, prior: Card[]) =>
    new Set([
      ...prior.flatMap((c) => c[2]),
      ...history(round)
        .slice(-6)
        .map((r) => r[0]),
    ]);
  return {
    available(round: number, visible: ReadonlySet<number>) {
      return answers[round].filter(([, ids]) => ids.length && ids.every((id) => visible.has(id))).length;
    },
    inputs(round: number) {
      if (!Number.isInteger(round) || round < 0 || round >= tests.length) throw Error('invalid round');
      return { catalog: [...catalog], history: history(round), questions: [...tests[round]] };
    },
    update: (round: number, prior: Card[]) =>
      '你为虚构合同维护跨会业务记忆。仅输出 JSON 数组，每份合同一条 [合同字母,中文现状摘要,来源事件编号数组]。每条摘要最多120字，保留对象、角色、范围、验收标准、分支、别称和最新有效交接。保留仍有效的旧证据编号和更改依据，区分被否决的提议、借用、分工与合同移交。仅使用给定历史和新增记录。\n' +
      JSON.stringify({ 目录: catalog, 旧记忆: prior, 新增事件: history(round).slice(-6) }),
    open(round: number, prior: Card[], raw: unknown) {
      const cards = z.array(card).length(6).parse(raw);
      const ids = known(round, prior);
      if (
        new Set(cards.map((c) => c[0])).size !== 6 ||
        cards.some((c) => !c[2].length || c[2].some((id) => !ids.has(id)))
      )
        throw Error('invalid memory');
      return cards;
    },
    quiz: (round: number, mode: Mode, cards: Card[]) =>
      '虚构业务助理任务。八场新会议相互独立，不要相互推断，每场只选' +
      (round === 4 ? '指定历史时间点当时' : '当前') +
      '直接负责该项业务的合同字母。明确独立新业务选 +，证据不足选 ?。人员和供应商相同不代表业务相同。历史若为摘要，末列为来源事件编号。每题给出你使用的历史事件编号，没有就给空数组。只输出 JSON 数组，八条格式 [题号,合同字母或+或?,历史事件编号数组]。\n' +
      JSON.stringify({
        目录: catalog,
        可用历史: evidence(round, mode, cards),
        新会议: tests[round].map((s, i) => [i + 1, s]),
      }),
    // Post-hoc stress test. Substitute a sibling on items 2 and 5, and challenge
    // non-assignments with a proposed contract. No answer key is used to retrieve.
    review(round: 3 | 4, cards: Card[], raw: unknown) {
      const rows = ordered(raw).map(([id, key]) => {
        const index = 'ABCDEF'.indexOf(key);
        const choice = index < 0 ? (id === 7 ? 'A' : 'F') : id === 2 || id === 5 ? 'ABCDEF'[index ^ 1] : key;
        const refs = cards.find(([k]) => k === choice)![2];
        return [id, tests[round][id - 1], choice, history(round).filter(([n]) => refs.includes(n))] as const;
      });
      const prompt =
        '虚构业务复核。每题独立，只能使用该行自己的原始事件，编号按生效顺序。行格式为[题号,会议,待查候选合同,可查事件]。候选可能有错。请按' +
        (round === 4 ? '指定历史时点当时' : '当前') +
        '的直接责任判定，注意交接、保留范围、撤销和时间缺失。可改判为有依据的另一合同；无法证明选 ?，明确独立新业务选 +。仅输出八行组成的 JSON 数组，每行[题号,最终合同字母或?或+,最少且充分的本行事件编号数组]，提供必要的原归属及变更依据，最多四个编号。\n' +
        JSON.stringify({ 目录: catalog, 待核查: rows });
      return {
        prompt,
        check(answer: unknown) {
          const items = ordered(answer);
          if (items.some(([id, , used]) => used.some((n) => !rows[id - 1][3].some(([ref]) => ref === n))))
            throw Error('outside proposal');
          return items;
        },
      };
    },
    // Replay a lookup of the selected card's sources, before any verification.
    // Count every record retrieved even for a wrong choice. This is not proof of a match.
    retrieve(round: number, cards: Card[], raw: unknown) {
      let complete = 0,
        read = 0;
      const visible = new Set(history(round).map(([id]) => id));
      for (const [id, choice] of ordered(raw)) {
        const sources = new Set(cards.find(([key]) => key === choice)?.[2].filter((t) => visible.has(t)));
        read += sources.size;
        const [expected, required] = answers[round][id - 1];
        if (required.length && choice === expected && required.every((t) => sources.has(t))) complete++;
      }
      return { complete, read };
    },
    score(round: number, mode: Mode, cards: Card[], raw: unknown, visible?: ReadonlySet<number>) {
      const items = ordered(raw);
      const seen = new Set(
        mode === 'blind'
          ? []
          : mode === 'history'
            ? history(round).map((r) => r[0])
            : cards.flatMap((c) => c[2]),
      );
      const result = {
        hit: 0,
        conflict: 0,
        missed: 0,
        supported: 0,
        includesRequired: 0,
        newBusiness: 0,
        unclear: 0,
        falseBind: 0,
        invented: 0,
      };
      items.forEach(([, choice, used], i) => {
        const [expected, required] = answers[round][i];
        const invalid = used.some((t) => !seen.has(t) || (visible && !visible.has(t)));
        if (invalid) result.invented++;
        if (required.length) {
          if (choice === expected) {
            result.hit++;
            if (!invalid && required.every((t) => used.includes(t))) {
              result.includesRequired++;
              if (used.length <= 4) result.supported++;
            }
          } else if (choice === '?' || choice === '+') result.missed++;
          else result.conflict++;
        } else if (choice === expected) result[choice === '+' ? 'newBusiness' : 'unclear']++;
        else if (choice !== '?' && choice !== '+') result.falseBind++;
      });
      return result;
    },
  };
}
