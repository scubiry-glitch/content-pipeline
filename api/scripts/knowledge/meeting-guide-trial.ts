// Synthetic, no production records or model calls. Share the existing frozen key.
import { memoryTrial } from './meeting-memory-fixture.js';
import {
  DEFAULT_RECALL_OPTIONS,
  selectCandidates,
} from '../../src/modules/meeting-notes/runs/staged/stage2Recall.js';

export const factGuide =
  '按交付或待决问题拆项，保留批次、条件、日期。区分发言人、执行人、委托人、验收方、付款方。区分提议、否决、决定、承诺和履约。标明什么从何时起转交，什么仍按原约定。没说的留空，不用参会名单补责任。';
export const guide =
  factGuide +
  '为每项找最相似的旧工作和最易混淆的另一解释，核对对象和适用条件。同题或同一目标只提示候选。逐一检查委托归属、最强反证及之后的交接、终止、例外。提案、异议不改变决定，部分移交只动对应事项。按工作发生时适用的条款判断，查不到关键前提就保留不确定。不要输出分析。';
type Vector = (text: string) => number[];
type Source = readonly [number, string];
export type Variant = { prompt: string; history: Source[] };
const date = (i: number) => new Date(Date.UTC(2026, 0, i)).toISOString();
const people = ['祝青', '白桑'];
const orgs = ['纸鹤社', '泊星铺', '鹿原厂'];
const names = (text: string) => people.filter((p) => text.includes(p));
export function guideRound(round: number, vector: Vector, reverse = false) {
  const { catalog, history, questions } = memoryTrial().inputs(round);
  // One synthetic eight-item agenda per wave. Pool records are supplied as decision texts.
  const anchor = {
    workspaceId: 'fiction',
    meetingId: 'now',
    meetingDate: date(history.length + 1),
    rawNames: questions.flatMap(names),
    personIds: [],
    entityNames: orgs.filter((o) => questions.some((q) => q.includes(o))),
    entityIds: [],
    scopeIds: [],
    texts: questions,
    embeddings: questions.map(vector),
  };
  const pool = history.map(([n, text]) => ({
    kind: 'decision' as const,
    nodeType: 'mn.decision',
    id: String(n),
    meetingId: 'past' + n,
    text,
    meetingDate: date(n),
    workspaceId: 'fiction',
    personIds: [],
    entityIds: [],
    rawNames: names(text),
    scopeIds: [],
    extra: {},
    embedding: vector(text),
  }));
  const picked = new Set(selectCandidates(anchor, pool, DEFAULT_RECALL_OPTIONS).map((c) => Number(c.id)));
  const short = history.filter(([n]) => picked.has(n));
  const tasks = questions.map((q, i) => [i + 1, q]);
  if (reverse) tasks.reverse();
  function variant(rows: Source[], guided: boolean) {
    const task =
      '虚构业务助理任务。八项独立，请只用给定资料，为每项选出' +
      (round === 4 ? '指定历史时间点当时' : '当前') +
      '直接负责这笔工作的合同字母。事件按时间先后编号。新业务选 +，证据不足选 ?。人员和供应商相同不代表业务相同。' +
      (guided ? guide : '') +
      '只输出 JSON 数组，八条 [题号,合同字母或+或?,最少且充分的历史事件编号数组]。每项至多四个编号，没有则给空数组。';
    return {
      history: rows,
      prompt: task + '\n' + JSON.stringify({ 目录: catalog, 历史: rows, 新会议: tasks }),
    };
  }
  return {
    A: variant(short, false),
    B: variant(short, true),
    C: variant(history, true),
    D: variant(history, false),
  };
}
export function gradeRound(round: number, variant: Variant, answers: unknown) {
  return memoryTrial().score(round, 'history', [], answers, new Set(variant.history.map(([n]) => n)));
}
