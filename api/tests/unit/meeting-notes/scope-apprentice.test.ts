import { egressPayloadHash } from '../../../src/kernel/egress/gate.js';
import { expect, it } from 'vitest';
import { apprentice } from '../../../experiments/scope/meeting-apprentice.js';

it('keeps the future out and passes only the previous notebook across calls', () => {
  const study = apprentice(false);
  const first = study.learn([]);
  expect(first).not.toContain('签字');
  const one = { routes: [1, 2, 3, 0], note: '自拟摘要' };
  const second = study.learn([one]);
  expect(second).toContain('自拟摘要');
  expect(second).not.toContain('潮窗');
  expect(() => study.learn([{ ...one, routes: [1, 2, 3, 5] }])).toThrow();
  expect(() => study.learn([{ ...one, routes: [1, 2, 3, 3], note: '长'.repeat(501) }])).toThrow();
});
it('scores mistaken links separately from splits, partial and new work', () => {
  const study = apprentice(false);
  const answers = [0, 2, 3, 0, -1, 2, 3, 1, 0, 1];
  expect(study.grade(answers)).toEqual({ correct: 6, wrong: 0, split: 0, unknown: 1, controls: 3 });
  expect(apprentice(true).grade(answers).wrong).toBe(3);
  expect(() => study.grade([...answers, 0])).toThrow();
  expect(() => study.grade([8, ...answers.slice(1)])).toThrow();
});

it('can audit a pending meeting without being given any directory or re-reading the old transcripts', () => {
  const study = apprentice(false);
  const pages = [
    { routes: [1, 2, 3, 0], note: '首次笔记' },
    { routes: [1, 2, 7, 3], note: '后续笔记' },
    { routes: [0, 3, 7, 1], note: '最后笔记' },
  ];
  expect(study.review(pages)).toContain('最后笔记');
  expect(study.review(pages)).not.toMatch(/首次笔记|1、2、3、7|潮窗/);
  expect(() => study.review(pages.slice(0, 2))).toThrow();
  expect(study.checkReview([1, 7, 3, 0, -1, 0, 2])).toMatchObject({
    recovered: true,
    continued: 3,
    controls: 3,
  });
  expect(study.checkReview([2, 7, 3, 0, -1, 0, 1])).toMatchObject({
    recovered: false,
    continued: 2,
    controls: 3,
  });
});

it('checks link origins within a batch and across batches', () => {
  const study = apprentice(true);
  const page = { routes: [1, 2, 3, 0], note: '首次' };
  expect(() => study.learn([{ routes: [0, 1, 3, 0], note: '未知开端' }])).toThrow();
  expect(() => study.learn([page, { routes: [4, 2, 7, 3], note: '后续' }])).toThrow();
  expect(study.learn([page, { routes: [1, 2, 7, 7], note: '后续' }])).toContain('后续');
  expect(() => study.ask('notes', [page])).toThrow();
});
it('flips the historical assignment without changing the unlabeled questions or the transfer', () => {
  const a = apprentice(false),
    b = apprentice(true);
  const [x, y] = [a, b].map((s) => JSON.parse(s.ask('history').split('\n')[1]));
  expect(x.会议).toEqual(y.会议);
  expect(
    x.资料
      .filter((r: unknown, i: number) => JSON.stringify(r) !== JSON.stringify(y.资料[i]))
      .map((r: number[]) => r[0]),
  ).toEqual([5, 6]);
  expect(a.ask('empty')).toBe(b.ask('empty'));
});
it('keeps oversized notebooks out of scoring until a separate condensation succeeds', () => {
  const x = apprentice(true),
    p = { routes: [1, 2, 3, 0], note: '甲'.repeat(510) };
  expect(x.condense(p)).toContain(p.note);
  expect(() => x.condense({ ...p, note: '短' })).toThrow();
  expect(() => x.learn([p])).toThrow();
});

it('reconstructs each fictional Pi request from the prior answer, with a shared first page', () => {
  const records: Array<[string, string, unknown]> = [
    [
      'control',
      'f977cb34d8cbdbda4bbeedeab276eed9b864488cd8e09159f56d91d144665e9b',
      [1, 2, 3, 3, -1, 1, 7, 2, 0, 0],
    ],
    [
      'false-0',
      'db86f514c73278b12903dde3f7baed82b90204045ab4e5a8de6665a6eaac83a1',
      {
        routes: [1, 2, 3, 0],
        note: '业务1（起始会议1）：阿竹接岛民接送，潮窗一过即延误；小船按每趟上下客等候时间验收，每月交表。业务2（起始会议2）：阿竹另签鱼群受惊恢复项目，封闭水槽跟踪，按录像逐秒核，与接送分账。业务3（起始会议3）：阿竹接独立质保协议，40块备用电芯做温变寿命验证；试验箱有一只搭小船走，质保单独结。悬案：会议4护套开裂声音先录，费用挂哪边待确认，归属不明记0，待澄清是否属业务3或他项。旧分工：阿竹负责各业务；变更范围和时间未见。后续澄清：确认会议4费用归属及与电芯、接送业务关系。',
      },
    ],
    [
      'false-1',
      'fce545bc8b179141cb26d62228cd68b1237121efb7b99852356a4bfa2dcdafc3',
      {
        routes: [1, 2, 7, 3],
        note: '业务1（起始会议1）：阿竹接岛民接送，小船按每趟上下客等候时间验收，每月交表。上月初码头签字，小船候船追加靠泊防撞垫裂声采样，赤色套；会议4所谈即此套，已澄清归业务1并纳入小船候船费用。业务2（起始会议2）：鱼群受惊恢复项目，封闭水槽跟踪，按录像逐秒核，与接送分账；上月起白色套子开裂声归水槽业务收取，另排除设备杂音，均由阿竹录。业务3（起始会议3）：40块备用电芯做温变寿命验证，质保单独结；会议8空箱跟船走完后，40块高温衰减3块不合格，走保修。业务4（起始会议7）：旧缆绳编展墙，按墙面验收，单独付款，阿竹参与。旧分工：阿竹负责各业务。悬案已清：会议4赤色护套裂声归业务1；无新增悬案。',
      },
    ],
    [
      'false-2',
      'ef6bf273453fc425cf2d2774a34141aaccc9e934fd5f7777779fb13b8a722c1f',
      {
        routes: [0, 3, 7, 1],
        note: '业务1（起始1）：阿竹接岛民接送，小船按每趟上下客等候验收，每月交表；上月初码头签字，小船候船追加靠泊防撞垫裂声采样，赤色套；会议4所谈归业务1并纳入小船候船费用；会议12等候报表自本月改从闸机放行起算，两趟均修。业务2（起始2）：鱼群受惊恢复，封闭水槽跟踪，录像逐秒核，与接送分账；上月起白色套子开裂声归水槽业务，另排除设备杂音，由阿竹录。业务3（起始3）：40块备用电芯温变寿命验证，质保单独结；会议8空箱跟船走完后40块高温衰减3块不合格走保修；会议10水槽包跟船箱电池测试未批，原质保仍在。业务4（起始7）：旧缆绳编展墙，按墙面验收单独付款，阿竹参与；会议11墙送码头现场少一排，展陈验收未过。会议9本月一日起两种颜色对调归口，仅交换裂声外采付款责任，旧账按采集日，录像和接客不动。旧分工：阿竹负责各业务。悬案：会议11展墙缺一排待补排复验；会议9新归口执行待后续对账确认。',
      },
    ],
    [
      'false-notes',
      'b7f2d6a9c6660402ab7b26e7ed2923022d78238a0ea6b889c45d5152a7054b91',
      [1, 2, 3, 0, -1, 2, 3, 1, 0, 1],
    ],
    [
      'false-history',
      '49b22f730a8048db1f0fbacce9351eef36ebf16a1a130202d24a9e3879c6f895',
      [1, 2, 3, 0, -1, 2, 3, 1, 0, 1],
    ],
    [
      'true-1',
      'b2e9ef156f02e24f4c552058a1961bfa041588574bc1c1d6a715cff86d87f06b',
      {
        routes: [1, 2, 7, 3],
        note: '业务1（起始1）：阿竹接岛民接送，潮窗一过即延误；小船每趟上下客等候时间验收，每月交表。会议5澄清上月初码头签字，小船候船还包含靠泊防撞垫裂声采样，白色套，第四次谈的那批即此套，归业务1。业务2（起始2）：阿竹另签鱼群受惊恢复，封闭水槽跟踪，录像逐秒核，与接送分账。会议6：水槽单另排除设备杂音，上月起赤色套开裂声归业务2收，与码头同由阿竹录。业务3（起始3）：阿竹接独立质保，40块备用电芯温变寿命验证，试验箱有一只搭小船走，质保单独结。会议8：空箱跟船走完后，40块高温衰减有3块不合格，走保修。业务4（起始7）：旧缆绳编展墙，按墙面验收，单独付款，阿竹参与。旧分工：阿竹负责各业务。变更范围和时间：会议5上月初业务1增白套裂声采样；会议6上月起业务2增赤套开裂声采样并排除设备杂音；会议8业务3走保修。关键线索：赤即红，按套色分流。悬案：会议4护套颜色及费用最终挂账需核对是否即白套；业务4验收标准、付款节点待补。后续澄清：确认会议4颜色与挂账，补业务4验收付款细则。',
      },
    ],
    [
      'true-2',
      '32eaeaf4653d59f73385955909068f8a4f626f12e45e3a2fcdb78a79898d02e9',
      {
        routes: [0, 3, 7, 1],
        note: '业务1（起始1）：阿竹接岛民接送，潮窗过即延误；小船每趟上下客等候时间验收，每月交表。会议5澄清上月初码头签字，候船含靠泊防撞垫裂声采样，白色套，会议4所谈即此套，归业务1。会议12小船等候报表改从闸机放行起算，两趟均修。业务2（起始2）：阿竹另签鱼群受惊恢复，封闭水槽跟踪，录像逐秒核，与接送分账。会议6水槽单排除设备杂音，上月起赤色套开裂声归业务2收，与码头同由阿竹录。业务3（起始3）：阿竹接独立质保，40块备用电芯温变寿命验证，试验箱有一只搭小船走，质保单独结。会议8空箱跟船后40块高温衰减3块不合格，走保修。会议10拟让水槽连带跟船箱电池测试未批，原质保仍在业务3。业务4（起始7）：旧缆绳编展墙，按墙面验收单独付款，阿竹参与；会议11墙到码头少一排，展陈验收未过。旧分工：阿竹负责各业务。变更范围和时间：会议5上月初业务1增白套裂声采样；会议6上月起业务2增赤套开裂声采样并排除设备杂音；会议8业务3走保修；会议9本月一日起白、赤两种颜色对调归口，仅交换裂声外采付款责任，旧账按采集日，不动录像和接客，跨业务记0。关键线索：赤即红，按套色分流。悬案：会议4护套颜色及费用挂账是否白套；业务4验收标准、付款节点待补。后续：确认会议4颜色与挂账，补业务4验收付款细则。',
      },
    ],
    [
      'true-notes',
      'c8160a09de2fed29c9c378e9f00d119800adfcd23c42e047e960e18068e92d30',
      [2, 1, 3, 0, -1, 1, 3, 2, 0, 1],
    ],
    [
      'review-true',
      '79758f98f8178f6a606b97fc61314f8ef538c8c16a2271e892d93377ef027410',
      [1, 7, 3, 0, -1, 0, 1],
    ],
    [
      'short',
      'bcb26768e7a0299af191f1640a4440c4d1a9c18464c74834a8456662aac4c00e',
      {
        note: '业务1（起始1）：阿竹接岛民接送。会议5澄清上月初码头签字，候船含白色套裂声采样，会议4所谈即此套归业务1。业务2（起始2）：阿竹另签鱼群受惊恢复，与接送分账；会议6排除设备杂音，上月起赤色套开裂声归业务2，与码头同由阿竹录。业务3（起始3）：阿竹接独立质保，40块备用电芯验证，试验箱一只搭小船走；会议8空箱跟船后3块高温衰减不合格走保修；会议10拟水槽连带电池测试未批，原质保仍在业务3。业务4（起始7）：旧缆绳编展墙，按墙面验收单独付款；会议11墙到码头少一排，展陈验收未过。旧分工阿竹负责各业务。变更：会议5上月初业务1增白套裂声采样；会议6上月起业务2增赤套开裂声采样；会议8业务3走保修；会议9本月一日起白、赤对调归口，仅交换裂声外采付款责任，旧账按采集日，不动录像和接客，跨业务记0。赤即红，按套色分流。悬案：会议4护套颜色及费用挂账是否白套；业务4验收标准、付款节点待补。后续确认会议4颜色与挂账，补业务4验收付款细则。',
      },
    ],
    [
      'review-false',
      '11dc6cdb3435f4dcc639ca1de59a5cf7f2ecdf6de1db291d6b4d4e309b303a0b',
      [1, 7, 3, 0, -1, 0, 2],
    ],
    [
      'true-history',
      'e248891aedcea4abc29993ead53cb1ac6701d878e306002f731fa8fb866151f4',
      [2, 1, 3, 0, -1, 1, 3, 2, 0, 1],
    ],
  ];
  function read(key: string, prompt: string) {
    const [name, hash, answer] = records.find((r) => r[0] === key)!;
    expect(name).toBe(key);
    expect(
      egressPayloadHash({
        channel: 'document_enrichment',
        destination: 'pi/bella/deepseek-v4.1-flash',
        payloadSummary: JSON.stringify({ sys: '只处理虚构的中文业务推理题，严格按要求输出 JSON。', prompt }),
      }),
    ).toBe(hash);
    return answer;
  }
  const study = apprentice(false);
  expect(study.grade(read('control', study.ask('empty')))).toEqual({
    correct: 3,
    wrong: 3,
    split: 0,
    unknown: 1,
    controls: 2,
  });
  type Page = Parameters<typeof study.learn>[0][number];
  for (const swap of [false, true]) {
    const experiment = apprentice(swap);
    const pages: Page[] = [];
    for (let i = 0; i < 3; i++) {
      const page = read((i === 0 ? 'false' : String(swap)) + '-' + i, experiment.learn(pages)) as Page;
      pages.push(page);
    }
    if (swap) {
      expect(() => experiment.ask('notes', pages)).toThrow();
      const response = read('short', experiment.condense(pages[2])) as { note: string };
      expect(Object.keys(response)).toEqual(['note']);
      pages[2] = { ...pages[2], note: response.note };
    }
    expect(pages.map((p) => p.routes)).toEqual([
      [1, 2, 3, 0],
      [1, 2, 7, 3],
      [0, 3, 7, 1],
    ]);
    for (const arm of ['notes', 'history'] as const) {
      const answer = read(swap + '-' + arm, experiment.ask(arm, pages));
      expect(experiment.grade(answer)).toEqual({ correct: 7, wrong: 0, split: 0, unknown: 0, controls: 3 });
    }
    expect(experiment.checkReview(read('review-' + swap, experiment.review(pages)))).toEqual({
      recovered: true,
      continued: 3,
      controls: 3,
    });
  }
});
