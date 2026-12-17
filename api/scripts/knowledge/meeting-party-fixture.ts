import {
  partyLedger,
  PARTY_INSTRUCTION,
  type PartyInput,
} from '../../src/modules/meeting-notes/scope/partyLedger.js';
import {
  projectLedger,
  LEDGER_INSTRUCTION,
  resolveLedger,
} from '../../src/modules/meeting-notes/scope/projectLedger.js';

// Fixed synthetic materials only. No arguments, database or local data files.
export function partyFixture() {
  const a = '云杏工坊',
    b = '蓝屿社';
  const cases: [string, string[]][] = [
    ['云杏工坊明早交付那批盐雾试验后的叶轮样件，先复测锈点。', [a]],
    ['这次由云杏工坊验收盲文导览册，重点抽查凸点高度。', [a]],
    ['叶轮的新涂层通过第二轮盐雾测试，云杏工坊负责补交耐腐蚀报告，蓝屿社收件验收。', [a, b]],
    ['蓝屿社周四提交改版的触读样张，云杏工坊按上次的凸点标准签收。', [a, b]],
    ['双方还有另两份互不相干的在途订单，没说具体是哪份。云杏工坊今日补交其中一份的发票给蓝屿社。', [a, b]],
    ['只知道蓝屿社下午负责收取本次交付的包裹，里面是哪份合同的货没人说得准。', [b]],
    ['只借云杏工坊上一份叶轮试验报告的排版举例，今天没讨论那个业务。', [a]],
    ['与蓝屿社的触读样张委托已撤销。会上明确不再制作，不再接收。', [b]],
    ['备选单位有云杏工坊和蓝屿社，未定承接方，也没有确定工作内容。', [a, b]],
    ['云杏工坊只是派人列席，上次的订单已经结清，本次未安排新工作。', [a]],
  ];
  const make = (text: string, i: number, when: string) => ({
    workspace: 'synthetic',
    id: 'private-' + i,
    when,
    title: '',
    text,
    goals: [],
    nodes: [
      {
        kind: 'mn.commitment' as const,
        key: 'private-node-' + i,
        sourceText: text,
        quote: text,
        originalAction: true,
      },
    ],
  });
  const current = cases.map(([text], i) => make(text, i, '3'));
  const history = [
    '青帆一期由云杏工坊提供海水泵叶轮，需以盐雾试验复测表面耐蚀性。',
    '青帆二期为云杏工坊制作展厅盲文导览，验收前先交付凸点高度符合标准的触读打样。',
  ].map((t, i) => make(t, i + 20, '1'));
  const input: PartyInput = {
    workspace: 'synthetic',
    docs: [...history, ...current],
    deny: new Set(),
    catalog: ['青帆一期', '青帆二期'].map((name, i) => ({
      id: 'p' + i,
      workspace: 'synthetic',
      name,
      kind: 'project',
      status: 'active',
      createdAt: '0',
    })),
    subjects: cases.flatMap(([quote, names], i) =>
      names.map((subject, j) => ({
        workspaceId: 'synthetic',
        meetingId: current[i].id,
        id: 'private-f-' + i + '-' + j,
        subject,
        predicate: '涉及',
        object: '讨论事项',
        quote,
        confidence: 1,
        subjectEntityId: subject === a ? 'private-a' : 'private-b',
        entityType: 'company',
        createdAt: '3',
      })),
    ),
  };
  const ledger = projectLedger(input),
    parties = partyLedger(input);
  const packets = current.map((d) => ledger(d.id, true));
  const keys = current.map((_, i) => 'Q' + (i + 1));
  const payload = Object.fromEntries(
    packets.map((p, i) => [keys[i], { ...p.request, parties: parties.requests.get(current[i].id) }]),
  );
  const prompts = [
    LEDGER_INSTRUCTION +
      '\n对 parties 另作独立判断。' +
      PARTY_INSTRUCTION +
      '\n每题 project 与 roles 独立作答。项目不确定仍可判断机构角色。最终只输出完整题号为键的 JSON 对象，格式 {"Q1":{"project":{},"roles":[]},...}。\n' +
      JSON.stringify(payload),
  ];
  function score(raw: unknown) {
    if (
      !raw ||
      typeof raw !== 'object' ||
      Object.keys(raw).length !== keys.length ||
      !keys.every((k) => Object.hasOwn(raw, k))
    )
      throw Error('misaligned responses');
    const values = keys.map((k) => (raw as Record<string, { project: unknown; roles: unknown }>)[k]);
    const projects = resolveLedger(
      packets,
      values.map((v) => v.project),
    );
    const links = parties.resolve(new Map(current.map((d, i) => [d.id, values[i].roles])));
    const describe = (list: typeof links.first) =>
      current.map((d) => ({
        project: projects.picks.find((p) => p.meeting === d.id)?.origin,
        roles: list.filter((r) => r.meeting === d.id).map((r) => r.role),
      }));
    return {
      first: describe(links.first),
      back: describe(links.back),
      invalid: projects.invalid,
      pending: projects.pending,
    };
  }
  return { prompts, score };
}
