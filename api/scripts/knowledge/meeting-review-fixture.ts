// Standalone fiction. The encoder may rank this material but cannot supply text.
import { previewFixture } from './meeting-preview-fixture.js';
import { workRetrieval } from './meeting-work-cases.js';
import { workIndex } from '../../src/modules/meeting-notes/scope/stageWork.js';
import {
  reviewStarts,
  REVIEW_INSTRUCTION,
  type ReviewRequest,
} from '../../src/modules/meeting-notes/scope/workReview.js';

export async function reviewFixture(encode: Parameters<typeof workRetrieval>[1]) {
  const { older, current } = previewFixture();
  function fiction(id: string, quote: string) {
    return { ...current[0], id, text: quote, nodes: [{ ...current[0].nodes[0], quote, sourceText: quote }] };
  }
  const rows = [
    current[0],
    current[4],
    current[1],
    fiction('new-1', '石泉的报警器报告只借用版式。另签合同，请石泉为药房设计恒温箱的防水外壳，月底交图纸。'),
    current[2],
    fiction(
      'new-2',
      '孤本漏扫的事已经验收。澄湾书屋接到新委托，要为聋哑读者独立开发手语导览程序，先交可用样机。',
    ),
  ];
  const names = [
    '调度台值班指南补全重交',
    '水生植物普查',
    '冷链告警器低温复位测试报告',
    '恒温箱外壳',
    '航标复测',
    '手语导览',
  ];
  const expected = [17, 0, 8, 0, 14, 0];
  const input = { workspace: 'fiction', docs: [...older, ...rows], catalog: [], deny: new Set<string>() };
  const prepare = workIndex(input);
  const rank = (await workRetrieval(input, encode)).byFact(true);
  const requests: ReviewRequest[] = [];
  const correct: number[] = [];
  for (const [i, d] of rows.entries()) {
    const packet = prepare(d.id, i === 1 ? [older[0].id] : [], true);
    const ranked = rank(d.id, 'd0')
      .filter((x) => !packet.eligible.includes(x.meeting))
      .slice(0, 5);
    correct.push(
      ranked.findIndex(
        (x) => x.meeting === older[expected[i] - 1]?.id && x.key === ['d3', '', 'd3', '', 'd0', ''][i],
      ),
    );
    await reviewStarts(packet, JSON.stringify([{ at: 'T1', kind: 'project', start: names[i] }]), prepare, {
      rank,
      infer: async (q) => {
        requests.push(q);
        return '{"uncertain":true}';
      },
    });
  }
  if (requests.length !== rows.length) throw Error('incomplete fiction');
  const cases = [
    requests,
    requests.map((q) => ({
      ...q,
      history: q.history
        .slice()
        .reverse()
        .map((r, i) => ({ ...r, at: 'A' + (i + 1) })),
    })),
  ];
  const prompts = cases.map(
    (arm) =>
      REVIEW_INSTRUCTION +
      '\n以下六题均为独立虚构案例。每题只用该题内编号。按题目顺序输出由六个上述对象组成的 JSON 数组，不解释。\n' +
      JSON.stringify(arm),
  );
  function score(arm: number, answers: unknown[]) {
    if (!cases[arm] || answers.length !== rows.length) throw Error('misaligned');
    const s = {
      available: 0,
      recovered: 0,
      wrong: 0,
      duplicate: 0,
      preserved: 0,
      merged: 0,
      held: 0,
      invalid: 0,
    };
    answers.forEach((answer, i) => {
      const offered = cases[arm][i].history;
      if (correct[i] >= 0) s.available++;
      if (!answer || typeof answer !== 'object' || Object.keys(answer).length !== 1) {
        s.invalid++;
        return;
      }
      if ('uncertain' in answer && answer.uncertain === true) {
        s.held++;
        return;
      }
      if ('independent' in answer && answer.independent === true) {
        s[expected[i] ? 'duplicate' : 'preserved']++;
        return;
      }
      const at = offered.findIndex((x) => 'same' in answer && answer.same === x.at);
      if (at < 0) {
        s.invalid++;
        return;
      }
      if (!expected[i]) s.merged++;
      else if (correct[i] === (arm ? offered.length - at - 1 : at)) s.recovered++;
      else s.wrong++;
    });
    return s;
  }
  return { prompts, score };
}
