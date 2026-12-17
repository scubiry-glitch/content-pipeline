import { createHash } from 'node:crypto';
import { recordFor } from './meeting-memory-trial.js';
import type { LanguageInput } from '../../src/modules/meeting-notes/scope/projectLanguage.js';

// Invented, independent orders. There are no imported assets or generated notes.
// The boolean is a registration delay, invisible to both retrieval and judgment.
const history: [string, boolean][] = [
  ['阿谷签了水鸟站的防撞窗改造。只验贴膜后每周误撞的飞禽数，透明度不作考核。', false],
  ['北楼展橱的膜要滤掉伤画的紫外线。阿谷登记每月褪色程度，不管有没有鸟。', true],
  ['给水鸟站做声纹普查，按夜间能从录音分辨出的物种数验收。阿谷负责编号。', true],
  ['同批话筒另用来排查果园的抽水机故障，听轴承的异响，阿谷交维修清单。', false],
  ['在果园树上绕银带，为了防止日灼，季末看树皮裂开的比例。', true],
  ['给漂流木搭的临时台架做承重，沙袋码三层不能下沉。阿谷负责撤场。', false],
  ['仓库新买的托架也做沙袋加载，考核卸载后是否回弹，不设下沉指标。', true],
  ['老渡口的浮桥要复测退潮时的高差，空载时测，阿谷签字。', false],
  ['北楼换热系统的工单按最远一间房的出风温度验收，不考核用电。', true],
  ['给果园换热的设备只按节约多少度电结算。阿谷取电表底数。', false],
  ['夜班三条摆渡船装防雾灯。只测对岸还能看清信号的距离。', false],
  ['给三条摆渡船做夜间噪音控制，入舱后测分贝，和灯具分开。', true],
  ['给水鸟站夜班装灯，不能照到鸟巢，阿谷负责遮挡。', false],
  ['北楼展厅录讲解词，阿谷负责去掉录音机的机械杂声。', true],
  ['果园围栏涂银漆，每月看漆膜起皮率。', false],
];
const probes: [string, number | null][] = [
  ['这周还是有两只撞上玻璃，阿谷让把贴纸的间距再收窄些。', 0],
  ['旧画右下角的红又浅了，确认一下窗上那层东西还能挡住多少短波光。', 1],
  ['昨晚只听出三种叫声，多架两支麦克风再数一遍。', 2],
  ['阿谷说水还抽得动，但录下来的转轴有咔嗒声，补上要换的零件。', 3],
  ['绕的那层反光料松了，朝阳面的树干已经裂了，得补一圈。', 4],
  ['那三层重物还没撤就陷下去了。临时搭的得拆了重来。', 5],
  ['把沙袋搬走后还是弯的，明天核对恢复原状需要多久。', 6],
  ['水位落到最低的时候别让人上去，量一下两头离水面的差值。', 7],
  ['把探头放在走廊尽头那一间，风口读数还差两度。', 8],
  ['换完以后少跑了多少千瓦时，得拿最早抄的那个数扣一下。', 9],
  ['起白茫茫那阵，让河那边的人报一下走多远就认不出闪光了。', 10],
  ['关舱门后仪器上还是六十多分贝，晚上再上船重测。', 11],
  ['是阿谷带去的那批设备，月底要复测，没说测哪项。', null],
  ['另签一笔独立合同给幼儿园采购拼图，与之前业务无关。', null],
];

export function fictionalSearch(distractors = false) {
  const workspace = 'fiction';
  const day = (n: number) => '2025-03-' + String(n).padStart(2, '0');
  const docs = [...history, ...probes].map(([text], i) => {
    const date = day(i < history.length ? i + 1 : 20);
    const j = i - history.length;
    const example =
      distractors && j >= 0 && probes[j][1] !== null
        ? '培训样例，不属本单：' +
          history[(j + 6) % history.length][0] +
          history[(j + 9) % history.length][0] +
          '本单只办：'
        : '';
    return {
      workspace,
      id: 'fake-id' + i,
      day: date,
      when: date + 'T00:00:00.000000Z',
      text: example + text,
      nodes: [],
    };
  });
  const runs = docs.map((d) => ({
    workspace,
    meeting: d.id,
    runId: d.id,
    at: d.when,
    first: true,
    last: true,
  }));
  const catalog = history.map(([, late], i) => ({
    workspace,
    id: 'key-' + i,
    kind: 'project' as const,
    status: 'active',
    name: '密档' + i,
    createdAt: day(late ? 23 : 1) + 'T00:00:00.000000Z',
  }));
  const refs = docs.flatMap((doc, i) => {
    const old = i < history.length;
    const source = old ? i : probes[i - history.length][1];
    if (source === null) return [];
    const date = old ? day(history[source][1] ? 24 : i + 1) : day(26);
    return [
      {
        meetingId: doc.id,
        kind: 'project',
        scopeId: catalog[source].id,
        boundAt: date + 'T02:00:00.000000Z',
      },
    ];
  });
  const x: LanguageInput = {
    workspace,
    docs,
    runs,
    catalog,
    refs,
    deny: new Set(),
    subjects: [],
    anchors: [],
    finished: new Map(runs.map((r) => [r.meeting, r.at])),
  };
  const targets = new Set(docs.slice(history.length).map((d) => d.id));
  return { x, targets, controls: new Set(docs.slice(-2).map((d) => d.id)) };
}

export function fullLedger(distractors: boolean) {
  const { x } = fictionalSearch(distractors);
  const letters = 'ABCDEFGHIJKLMNO';
  const records = x.docs.map((d, i) => ({
    i,
    order: createHash('sha256').update(d.id).digest('hex'),
    lines: recordFor(x, d, true).lines,
  }));
  const tests = records.slice(history.length).sort((a, b) => a.order.localeCompare(b.order));
  const prompt = {
    历史: records.slice(0, history.length).map((r) => [letters[r.i], r.lines]),
    本场: tests.map((t) => t.lines),
  };
  function score(answers: string[]) {
    if (answers.length !== tests.length) throw Error('incomplete ledger answers');
    const out = { early: 0, late: 0, falseLink: 0, conflict: 0, invalid: 0 };
    tests.forEach((t, i) => {
      if (answers[i] === '0') return;
      const m = /^([A-O])([1-9])1$/.exec(answers[i]);
      if (!m || !t.lines[+m[2] - 1]) {
        out.invalid++;
        return;
      }
      const source = letters.indexOf(m[1]);
      const expected = probes[t.i - history.length][1];
      if (expected === null) out.falseLink++;
      else if (source !== expected) out.conflict++;
      else {
        out.late++;
        if (!history[source][1]) out.early++;
      }
    });
    return out;
  }
  return { prompt, score };
}
