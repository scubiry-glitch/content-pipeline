import {
  mandateCases,
  MANDATE_INSTRUCTION,
  type MandateInput,
} from '../../src/modules/meeting-notes/scope/mandateProof.js';

// No inputs or data access. Each director orders two similar deliveries from the same shop.
export function mandateFixture() {
  const lines = [
    ['桃浦工坊周三补交南厅那批低压灯的质检报告', '青栈计划', '南厅低压灯的质检单', '北厅低压灯的质检单'],
    [
      '青杏社答应重做盲文展签第九批的触读测试',
      '南斗展陈',
      '第九批盲文展签的触读记录',
      '第十九批盲文展签的触读记录',
    ],
    ['紫贝厂为西馆的铝制边框补发垫圈', '画桥一期', '西馆铝制边框配件', '西馆木制边框配件'],
    ['本周由雪衣所验收七号库到货的样品架', '桐舟建库', '七号库收到的样品架', '从七号库发往三号库的样品架'],
    [
      '晨雀组负责把海水泵叶轮送到白湾码头',
      '听风工程',
      '送到白湾码头的海水泵叶轮',
      '白湾码头发往外岛的海水泵叶轮',
    ],
    ['云砚社周五交付西语版字幕的时间码', '春汐巡展', '西班牙语字幕时间码', '葡萄牙语字幕时间码'],
  ];
  const keys = lines.map((_, i) => 'Q' + (i + 1));
  const groups = [0, 1, 2].map((mode) =>
    lines.map(([action, name, correct, wrong], i) => {
      const shop = ['桃浦工坊', '青杏社', '紫贝厂', '雪衣所', '晨雀组', '云砚社'][i];
      const quote =
        shop +
        '名下的' +
        (mode === 2 ? wrong : correct) +
        '归入《' +
        (mode === 2 ? lines[(i + 1) % lines.length][1] : name) +
        '》委托单。';
      const workspace = 'synthetic',
        meeting = 'private-m' + i,
        key = 'private-action' + i,
        agenda = 'private-agenda';
      const input: MandateInput = {
        workspace,
        docs: [
          {
            workspace,
            id: meeting,
            title: '',
            goals: [],
            when: '1',
            text: action + '\n\n' + quote,
            nodes: [{ key, kind: 'mn.commitment', quote: action, sourceText: action, originalAction: true }],
          },
        ],
        anchors: [{ meeting, workspace, key, agenda, turns: [1], at: '2', agendaAt: '2' }],
        claims: [
          { meeting, workspace, key, id: 'private-claim', agenda, text: '', turns: [2], quote, at: '2' },
        ],
        runs: new Map([[meeting, '3']]),
        deny: new Set(),
        catalog: lines.map(([, name], j) => ({
          workspace,
          id: 's' + j,
          name,
          kind: 'project',
          status: 'active',
          createdAt: '0',
        })),
      };
      return mandateCases(input, true)[0];
    }),
  );
  const arms = [
    [0, 0, 0, 0, 0, 0],
    [1, 1, 1, 1, 1, 1],
    [2, 2, 2, 2, 2, 2],
    [2, 0, 1, 0, 1, 2],
    [0, 1, 2, 2, 0, 1],
    [1, 2, 0, 1, 2, 0],
  ];
  const prompts = arms.map(
    (modes) =>
      MANDATE_INSTRUCTION +
      ' 只输出含全部题号的 JSON 对象，例如 {"Q1":{},"Q2":{"at":"E1","project":"某项工程"}}。\n' +
      JSON.stringify(
        Object.fromEntries(modes.map((mode, i) => [keys[i], groups[mode][i].request(mode !== 0)])),
      ),
  );
  function score(batch: number, raw: unknown) {
    if (
      !raw ||
      typeof raw !== 'object' ||
      Object.keys(raw).length !== keys.length ||
      !keys.every((k) => Object.hasOwn(raw, k))
    )
      throw Error('misaligned responses');
    const counts = { correct: 0, wrong: 0, abstained: 0, invalid: 0 };
    for (const [i, k] of keys.entries()) {
      const answer = (raw as Record<string, unknown>)[k];
      const mode = arms[batch][i];
      const r = groups[mode][i].resolve(answer, mode !== 0);
      if (r) counts[mode === 1 && r.scope === 's' + i ? 'correct' : 'wrong']++;
      else if (JSON.stringify(answer) === '{}') counts.abstained++;
      else counts.invalid++;
    }
    return counts;
  }
  return { prompts, score };
}
