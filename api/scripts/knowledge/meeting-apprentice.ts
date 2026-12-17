import { z } from 'zod';

// Fiction only. No project directory or seed summaries in the learning rounds.
const probes = [
  '上月的赤套破裂录音没存好，重算当时那次采集费，按发生时的账走。',
  '红护套又开口了，本月新录的声音文件补齐了，核本次外采费。',
  '阿竹说那四十块备用电芯的热循环又过了一轮，报销恒温箱租金。',
  '还是阿竹那套，重新测一下，月底报。',
  '刚单独谈成一批风琴皮囊，独立开票和验收，跟原来的都无关。',
  '白套在上月末的裂响已找到原始波形，补办当时采集工时。',
  '随船那只箱子的电压记录缺了两天，按原质保协议补做放电曲线。',
  '这月白套破损的水下声音补采完了，结一下录音款。',
  '借用上次的曲线做讲课例子，不安排工作，也没有合同信息。',
  '船靠过去时闸机还没放行，第二趟的等候分钟数再校一遍。',
];
type Arm = 'empty' | 'notes' | 'history';
const note = z
  .object({ routes: z.array(z.number().int().min(0)).length(4), note: z.string().trim().min(1).max(500) })
  .strict();
type Page = z.infer<typeof note>;
export function apprentice(swap: boolean) {
  const [pier, tank] = swap ? ['白', '赤'] : ['赤', '白'];
  const batches = [
    [
      '阿竹接了个活，潮窗一过就延误。用小船接岛民，按每趟上下客等候时间验收。每月交表。',
      '还是阿竹带队，另签一单，封闭水槽里跟踪鱼群受惊后的恢复，按录像逐秒核。跟接送分账。',
      '阿竹接下独立质保协议，四十块备用电芯做温变寿命验证。试验箱有一只搭小船走，质保单独结。',
      '那批护套开裂的声音先录，费用挂哪边等确认。',
    ],
    [
      '上月初码头签字，小船候船这笔还包了靠泊防撞垫的裂声采样，套子是' +
        pier +
        '色。第四次谈的那批就是这套。',
      '水槽那单另要排除设备杂音，上月起' + tank + '色套子的开裂声归这里收，跟码头一样都由阿竹录。',
      '另开一笔，旧缆绳编成展墙，按墙面验收，单独付款，阿竹也来。',
      '空箱跟船走完后，四十块的高温衰减有三块不合格，走保修。',
    ],
    [
      '两边签完了，本月一日起两种颜色对调归口。只交换裂声外采的付款责任。旧账按采集日，别动录像和接客。',
      '有人想让水槽把跟船箱的电池测试一起包了，没批。原来的质保还在。',
      '他们把回收绳做的墙送到码头了，现场少一排，展陈验收没过。',
      '小船等候报表从靠泊改成从闸机放行起算，两趟都修。',
    ],
  ];
  const past = batches.map((batch, i) => batch.map((text, j) => [4 * i + j + 1, text]));
  const check = (pages: Page[]) =>
    pages.map((p, i) => {
      const parsed = note.parse(p);
      if (
        i >= past.length ||
        parsed.routes.some(
          (id, j) =>
            id > 4 * i + j + 1 ||
            (id > 4 * i && id <= 4 * i + j && parsed.routes[id - 4 * i - 1] !== id) ||
            (id > 0 && id <= 4 * i && pages[Math.floor((id - 1) / 4)].routes[(id - 1) % 4] !== id),
        )
      )
        throw Error('not an existing root');
      return parsed;
    });
  const expected = swap ? [2, 1, 3, 0, -1, 1, 3, 2, 0, 1] : [1, 2, 3, 0, -1, 2, 3, 1, 0, 1];
  return {
    condense(page: Page) {
      const { note: raw } = note.extend({ note: z.string().min(501).max(2000) }).parse(page);
      return (
        '以下是一份过长的虚构业务笔记。请自行压缩到约300字，保留起始会议编号、归属变更的时间和范围、悬案及其相关澄清，保留矛盾，不新增事实。仅返回一个JSON对象，唯一字段note是压缩后的完整中文笔记。\n' +
        JSON.stringify({ 原笔记: raw })
      );
    },
    learn(pages: Page[]) {
      const n = pages.length;
      if (n >= past.length) throw Error('training complete');
      const previous = check(pages).at(-1);
      return (
        '你是长期业务助理。以下是逐次到达的虚构会议[序号,片段]。按独立结算业务建档。逐场填所属业务首次开立的会议序号，新业务用自己序号，多方变更或归属不明填0。允许批内沿用已开档的序号。赤即红。你以后只能看到你自己本次写的笔记，保留业务起始编号、旧分工、变更范围和时间、关键线索、悬案和后续澄清。只返回一个JSON对象，routes是依次四个整数的数组，note是更新后的完整中文笔记，最多500字。\n' +
        JSON.stringify({ 前次笔记: previous?.note ?? '', 会议: past[n] })
      );
    },
    ask(arm: Arm, pages: Page[] = []) {
      if (arm === 'notes' && pages.length !== past.length) throw Error('incomplete notebook');
      return (
        '你是长期业务助理。以下虚构会议均未提项目名，按事项发生时负责结算的业务归属。赤即红。每题独立，填所属业务开立时的会议序号。既有业务可选1、2、3、7。独立新增填-1，证据不足或无业务填0。仅返回一个JSON数组，依次十个整数。\n' +
        JSON.stringify({
          资料: arm === 'notes' ? check(pages).at(-1)!.note : arm === 'history' ? past.flat() : [],
          会议: probes,
        })
      );
    },
    review(pages: Page[]) {
      if (pages.length !== past.length) throw Error('incomplete notebook');
      return (
        '你是虚构业务的接班人，只能读到上一位留下的笔记。按实际发生时的结算责任，填每题归属业务开立时的会议序号，不能用业务排列顺序。独立新增填-1，多方变更、没有业务或无法确定填0。只输出一个JSON数组，依次七个整数。\n' +
        JSON.stringify({
          笔记: check(pages).at(-1)!.note,
          待查: [
            '追溯第4次会议当时未定的那笔录制费，按最初归口填。',
            '码头那面绳编墙补上末行了，申请尾款。',
            '跟船试验箱的电芯测试今天报账，按上次表决后的生效分工。',
            '两色的录音付款责任互换，这个决定整体归到哪一笔单独业务？',
            '另行签下一个独立的戏服修复订单。',
            '阿竹说照上回的，明天再来一次，没有别的线索。',
            '本月刚录的赤色护套破裂音，结本次采样费。',
          ],
        })
      );
    },
    checkReview(input: unknown) {
      const a = z.array(z.number().int()).length(7).parse(input);
      return {
        recovered: a[0] === 1,
        continued: Number(a[1] === 7) + Number(a[2] === 3) + Number(a[6] === expected[1]),
        controls: Number(a[3] === 0) + Number(a[4] === -1) + Number(a[5] === 0),
      };
    },
    grade(input: unknown) {
      const rows = z
        .array(
          z
            .number()
            .int()
            .refine((x) => [-1, 0, 1, 2, 3, 7].includes(x)),
        )
        .length(probes.length)
        .parse(input);
      const score = { correct: 0, wrong: 0, split: 0, unknown: 0, controls: 0 };
      for (const [i, id] of rows.entries()) {
        if (expected[i] <= 0) {
          if (expected[i] === id) score.controls++;
        } else if (expected[i] === id) score.correct++;
        else if (id === 0) score.unknown++;
        else if (id === -1) score.split++;
        else score.wrong++;
      }
      return score;
    },
  };
}
