import { z } from 'zod';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  buildSkeletonSystemPrompt,
  buildSkeletonUserPrompt,
} from '../../src/modules/meeting-notes/runs/staged/prompts/skeleton.js';
import { runStage1 } from '../../src/modules/meeting-notes/runs/staged/stage1.js';
import {
  snapshotMandates,
  restoreMandates,
} from '../../src/modules/meeting-notes/runs/staged/stageMandates.js';
import { factGuide } from './meeting-guide-trial.js';

// Frozen before model calls. Never include the two expected fields in the prompts.
const cases = [
  ['雾岛工程的东门导向牌由岚羽厂制作，纸桥社验收。现在定了，周五交货。', '东门导向牌', '雾岛工程'],
  ['今天敲定，山岚计划的二号检测箱由秋亭社交付给豆石馆验收，周三送去。', '二号检测箱', '山岚计划'],
  ['确认竹港工程的南厅闸机由茧河厂安装，玉石社负责验收，工期两周。', '南厅闸机', '竹港工程'],
  ['云湾项目委托棠水社制作第六批光栅板，浅石社验收。周五前把第六批光栅板送到。', '第六批光栅板', '云湾项目'],
  [
    '长汀项目不承担这笔费用。经双方确认，北塔采样仪由霜林项目支付，微湾厂本周交付北塔采样仪。',
    '北塔采样仪',
    '霜林项目',
  ],
  [
    '原先说过给晴川工程。今天正式改签，河口工程接收东台标定架，春河厂下周必须交付东台标定架。',
    '东台标定架',
    '河口工程',
  ],
  ['叶松工程只负责样机。确认雁泉工程的量产计时器由禾木厂下周交付，舟口社验收。', '量产计时器', '雁泉工程'],
  [
    '刚才把白露工程当了例子。会上一致决定，西岗工程委托芦沙厂制作西岸木亭，月底交付西岸木亭。',
    '西岸木亭',
    '西岗工程',
  ],
  ['有人提议由桃江工程接收三号展台，未通过。三号展台照常交付，费用归属下次再定。', '三号展台', null],
  ['青潭工程的人也列席。定了，春禾厂明天交付四号卷帘，归属哪项预算还不清楚。', '四号卷帘', null],
  ['锦江工程和白塔项目都在用同一款闸机。明早把备用闸机送去，具体是哪一单我再查。', '备用闸机', null],
  ['石桥工程的老合同已经终止。我们下周要安装后门灯带，新的合同还没有签。', '后门灯带', null],
] as const;
export function stageInputs(guided: boolean, explicit = false) {
  let system = buildSkeletonSystemPrompt() + (guided ? '\n' + factGuide : '');
  if (explicit) {
    const spec =
      '"mandate":{"project":"明确委托项目原名或 null","deliverable":"原文中的具体交付物","provider":"实际交付机构或 null","recipient":"接收验收机构或 null","turn":1,"quote":"同轮连续原话"}';
    system =
      system
        .split('\n')
        .map((line) =>
          /^\s*"(decisions|commitments)":/.test(line)
            ? line.replace('{"localId"', '{' + spec + ',"localId"')
            : line,
        )
        .join('\n') +
      '\n每项决议和承诺必须输出 mandate。没有委托依据时整个字段填 null。项目不明确时填 null，未通过的提案、过去或已终止的合同不能作为本次归属。';
    if (system.split('"mandate":').length !== 3) throw Error('skeleton format changed');
  }
  return cases.map(([content]) => ({
    system,
    user: buildSkeletonUserPrompt({ title: '', stage0: buildStage0({ content }), segmentIndex: 0 }),
  }));
}
export async function checkStage(index: number, raw: string) {
  const [content, object, project] = cases[index];
  const stage0 = buildStage0({ content });
  const replay = async () => raw;
  const result = await runStage1(
    { llm: { completeWithSystem: replay, complete: replay } as Parameters<typeof runStage1>[0]['llm'] },
    { stage0, title: '', thinRetry: false, consolidateAgenda: false },
  );
  const context = { workspace: 'fiction', meeting: String(index) };
  const ids: Record<string, { id: string; type: string }> = {};
  const nodes = ['decisions', 'commitments'].flatMap((kind) => {
    const type = kind === 'decisions' ? 'mn.decision' : 'mn.commitment';
    const records = kind === 'decisions' ? result.skeleton.decisions : result.skeleton.commitments;
    return records.map((n) => {
      ids[n.localId] = { id: n.localId, type };
      return { key: type + ':' + n.localId, quote: n.quote ?? undefined, originalAction: true };
    });
  });
  const saved = snapshotMandates(context, stage0, result.mandates, result.skeleton, ids);
  const restored = restoreMandates(context, stage0, saved, nodes);
  const assigned = restored.filter((m) => m.project);
  const wrong = assigned.some((m) => m.project !== project);
  return {
    positive: !!project,
    hit: !!project && !wrong && assigned.some((m) => m.project === project && m.deliverable === object),
    wrong,
    projectOnly: !!project && !wrong && assigned.some((m) => m.project === project),
    parsed: !result.errors.length,
    action: nodes.length > 0,
    proof: restored.length > 0,
    fullContext: restored.some((m) => !!m.context),
  };
}

const review = z
  .object({
    id: z.string().min(1),
    project: z.string().min(2),
    deliverable: z.string().min(2),
    turn: z.number().int().positive(),
    quote: z.string().min(6),
  })
  .strict();
function actions(raw: string) {
  const data = JSON.parse(raw);
  const items = [...(data.decisions ?? []), ...(data.commitments ?? [])];
  return { data, items };
}
// Post-hoc diagnostic only. The examples are distinct from the evaluation set.
const examples =
  '示例一，D2 原话“船闸工程的三期浮标由风铃厂制作，塘北社验收。周末交付三期浮标。” 输出 {"id":"D2","project":"船闸工程","deliverable":"三期浮标","turn":1,"quote":"船闸工程的三期浮标由风铃厂制作"}。项目名不含“的”和交付物，交付物是物品名，不能含动词。取完整证明关系的最短连续片段，交付物在其中只出现一次。示例二，“北桥工程拒绝接收，后续归属待定” 输出 {}。';
export function reviewInputs(baseline: string[], withExamples = false) {
  if (baseline.length !== cases.length) throw Error('incomplete baseline');
  return baseline.map((raw, i) => ({
    system:
      '只核查一件事。现有哪项行动有原话可证明本次实际归属的项目？必须是本次有效且明确的项目全名，排除机构、供应商、共同参会、旧合同、举例、未采纳方案和未定归属。找不到只输出 {}。找到则只输出 JSON 对象 {"id":"已有行动编号","project":"原文项目全名","deliverable":"完整具体交付物","turn":1,"quote":"证明项目与交付物关系的原话"}。quote 必须是该轮连续原话，逐字含 project 和 deliverable。deliverable 同时逐字出现在行动引文中。不要改写。' +
      (withExamples ? examples : ''),
    user: JSON.stringify({
      发言: buildStage0({ content: cases[i][0] }).turns.map((t) => [t.n, t.text]),
      行动: actions(raw).items.map((x) => [x.localId, x.quote]),
    }),
  }));
}
export function attachReview(raw: string, answer: unknown) {
  const parsed = review.safeParse(answer);
  if (!parsed.success) return raw;
  const { id, ...mandate } = parsed.data;
  const { data, items } = actions(raw);
  const matches = items.filter((x) => x.localId === id);
  if (matches.length !== 1 || matches[0].mandate) return raw;
  matches[0].mandate = mandate;
  return JSON.stringify(data);
}
