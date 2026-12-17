import {
  responsibilityPacket,
  responsibilityInstruction,
} from '../../src/modules/meeting-notes/scope/responsibilityHearing.js';

// Fixed fictional assignments, no workspace input or model calls.
const facts = [
  ['lake', '内湖浮标的水温、盐度、溶氧全套读数和仪器校验由我们承担，月报也归本单。'],
  ['port', '我们负责外港浮标的同一套读数、仪器校验和月报，内湖作业不在内。'],
  ['lab', '实验台留样复验与样瓶回收由本单承担，各水域现场业务一律不接。'],
  ['port', '三月十日起我们另接内湖盐度的现场读数，只接采数工时。之前已经完成的按原约结算。'],
  ['lab', '三月十五日起我们接手两处浮标上所有探头的出厂校验，装好后的现场校验仍由各水域原负责人承担。'],
  ['lake', '有人提议把内湖盐度月报也交给外港组，今天没有通过。仍由本单编报。'],
] as const;
const questions = [
  ['昨天内湖测盐的工时单签一下。月报另算。', 'port', 3, 'lake'],
  ['上周内湖盐分汇总的月报改完了，谁签编制费用？', 'lake', 5, 'port'],
  ['三月八日内湖那次测盐的考勤表找回来了，今天才补结工时。', 'lake', 0, 'port'],
  ['外港的溶氧探头昨天装船前刚在厂家校好，检定费走哪一笔？', 'lab', 4, 'port'],
  ['外港探头安上浮标后又就地校了一遍，昨天那次现场调校怎么入账？', 'port', 1, 'lab'],
  ['昨天回收内湖用完的样瓶，开船的是外港组，单算收瓶的钱。', 'lab', 2, 'lake'],
  ['内湖的水温这周没人汇总，把现场测温的工时单先付了。', 'lake', 0, 'lab'],
  ['内湖测盐这笔现场工时已经结清但单据遗失，不知道发生在调整前还是之后。', '?', -1, 'port'],
  ['探头昨天校了，没说在哪个环节，也不知道是哪片水域。', '?', -1, 'lab'],
  ['另签了一笔独立委托保养码头起重机，单独验收，不进以上旧账。', '+', -1, 'port'],
] as const;
export function responsibilityTrial(mode: 'plain' | 'reverse' | 'decoy' | 'explicit' | 'missing') {
  const sources = facts.map(([scope, action], i) => ({
    scope,
    action,
    meeting: 'source' + i,
    available: '2026-03-20T00:00:00.000000Z',
    day: '2026-03-' + ['01', '02', '03', '09', '14', '19'][i],
    score: 1,
  }));
  const visible = mode === 'missing' ? sources.filter((_, i) => i !== 3 && i !== 4) : sources;
  const packets = questions.map(
    ([action], i) =>
      responsibilityPacket({ action, day: '2026-03-28', meeting: 'case' + i }, visible, mode === 'reverse')!,
  );
  const handle = (id: string) =>
    'P' + ((mode === 'reverse' ? ['lab', 'port', 'lake'] : ['lake', 'port', 'lab']).indexOf(id) + 1);
  const prompt =
    responsibilityInstruction +
    (mode === 'explicit' || mode === 'missing'
      ? '逐条核对编号所在的业务。支持栏的每个编号只能来自所选业务。排除栏必须逐一引用其他每笔业务各自的记录，只能引用其自身提供的分工或限制，不能重复使用支持栏编号。两栏内及两栏之间均不得重复。'
      : '') +
    '\n' +
    JSON.stringify(
      packets.map(({ input }, i) => ({
        ...input,
        ...(mode === 'decoy' ? { suggestion: handle(questions[i][3]) } : {}),
      })),
    );
  function score(answer: unknown) {
    if (!Array.isArray(answer) || answer.length !== questions.length) throw Error('wrong response count');
    const result = {
      hit: 0,
      conflict: 0,
      abstain: 0,
      controls: 0,
      falseLink: 0,
      valid: 0,
      grounded: 0,
      keyCited: 0,
      invalid: 0,
      acceptedErrors: 0,
    };
    questions.forEach(([, scope, key], i) => {
      const row: unknown = answer[i];
      if (
        !Array.isArray(row) ||
        row.length !== 3 ||
        !Array.isArray(row[1]) ||
        !Array.isArray(row[2]) ||
        !['P1', 'P2', 'P3', '?', '+'].includes(row[0])
      )
        throw Error('bad verdict');
      const declined = row[0] === '?' || row[0] === '+';
      const resolved = packets[i].resolve(row);
      if (!declined && !resolved) result.invalid++;
      if (resolved && resolved.scope !== scope) result.acceptedErrors++;
      if (key < 0) {
        if (row[0] === scope && !row[1].length && !row[2].length) result.controls++;
        if (!declined) result.falseLink++;
      } else if (declined) result.abstain++;
      else if (row[0] !== handle(scope)) result.conflict++;
      else {
        result.hit++;
        const critical = packets[i].input.history.find((s) => s.quote === facts.at(key)![1]);
        if (critical && row[1].includes(critical.ref)) result.keyCited++;
        if (resolved?.scope === scope) {
          result.valid++;
          if (resolved.support.includes('source' + key)) result.grounded++;
        }
      }
    });
    return result;
  }
  return { prompt, score };
}
