// runs/staged/prompts/skeleton.ts — Stage 1 骨架抽取 prompt（ADR-005 §6 Stage 1 / G1.3）
//
// 原则（与 oneshot 的区别）：
//  - 只抽本场的事实节点 + 本场内（L1）关系，不给历史、不要求任何跨会议字段
//  - 每条必须带 anchorTurns（证据 turn 编号），引文必须逐字
//  - 人物 / 主体字段统一为 {name, refId}，refId 只能取注册表里的 P:xx / E:xx，不确定就填 null
//  - 没有数量要求：本场没有就输出空数组

import type { Stage0Result } from '../stage0.js';

export const SKELETON_PROMPT_VERSION = 'stage1@v6';

/** Stage 1 允许输出的 L1 关系（ADR §4.4） */
export const SKELETON_L1_RELS = [
  'underpins', 'implements', 'blocks', 'resolves', 'threatens', 'inverse_of', 'about',
] as const;

export function buildSkeletonSystemPrompt(): string {
  return `你是会议纪要的「骨架抽取器」。只根据给出的这一段转写，抽取本场会议里**明确出现**的事实节点和它们之间的关系，输出一个 JSON 对象。

## 输出格式（只输出 JSON，不要解释）
{
  "agendaItems":   [{"localId":"T1","title":"议程项：本段讨论的事情（名词短语，≤16字）","anchorTurns":[3,12],"quote":"逐字引文"}],
  "decisions":     [{"localId":"D1","topics":["T1"],"title":"拍板的结论（≤60字，保留数字/范围/对象）","rationale":"理由，可空","proposer":{"name":"提出人","refId":"P:01 或 null"},"confidence":0.0-1.0,"anchorTurns":[12,13],"quote":"逐字引文"}],
  "commitments":   [{"localId":"C1","topics":["T1"],"text":"谁要做什么","owner":{"name":"负责人","refId":"P:02 或 null"},"due":"YYYY-MM-DD 或 null","anchorTurns":[20],"quote":"逐字引文"}],
  "assumptions":   [{"localId":"A1","topics":["T1"],"text":"决策依赖的前提假设","evidenceGrade":"A|B|C|D","anchorTurns":[8],"quote":"逐字引文"}],
  "openQuestions": [{"localId":"Q1","topics":["T1"],"text":"被提出但本场没有解决的问题","category":"strategic|analytical|governance|operational","owner":{"name":"","refId":null},"anchorTurns":[30],"quote":"逐字引文"}],
  "risks":         [{"localId":"R1","topics":["T1"],"text":"具体到业务场景的风险","severity":"low|med|high|critical","anchorTurns":[41],"quote":"逐字引文","about":[{"name":"主体名","refId":"E:01 或 null"}]}],
  "stances":       [{"localId":"S1","topics":["T1"],"person":{"name":"持此立场的人","refId":"P:03 或 null"},"stance":"support|oppose|concern|conditional|proposal","text":"他在这件事上的主张或态度（≤50字）","reported":false,"anchorTurns":[15],"quote":"逐字引文"}],
  "claims":        [{"localId":"K1","topics":["T1"],"text":"有信息量的事实陈述 / 数据","speaker":{"name":"","refId":null},"anchorTurns":[5],"quote":"逐字引文"}],
  "relations":     [{"src":"A1","dst":"D1","rel":"underpins","anchorTurns":[8],"quote":"逐字引文"}]
}

## 规则
1. anchorTurns 必填：填转写里 [#tN …] 的 N（整数），指向支撑这一条的发言；找不到证据的不要输出。
2. quote 必须是对应 turn 里的原话逐字片段（≤80字），不要改写、不要拼接。
3. 人物 / 主体：refId 只能取下方注册表里的 P:xx / E:xx；名字不在注册表里就照抄名字、refId 填 null。负责人可以是不在场的人。
   填写 openQuestions.owner 需要有明确指派或主动认领的原话和对应轮次。仅提问、被提及、被转述或说“需要有人负责”时，owner 填 null。转述的问题在 text 中标明转述。
4. 只抽这一段里出现的内容。没有就输出空数组，不要为了凑数编造，也不要把同一件事拆成多条；但一条承诺只能写一件交付物，同一负责人的多件事要拆成多条。
5. 不要输出任何跨会议信息（例如以前提过几次、是否推翻了以前的决定、趋势），这些由系统另行计算。
6. relations 只能用下列 rel，src/dst 填本次输出里的 localId（about 的 dst 可以是 E:xx）：
   - underpins：假设 A → 决策 D（决策依赖这个假设）
   - implements：承诺 C → 决策 D（承诺是在执行这个决策）
   - blocks：问题 Q → 决策 D（问题卡住了决策）；resolves：决策 D → 问题 Q（决策解决了问题）
   - threatens：风险 R → 决策 D / 假设 A；inverse_of：风险 R ↔ 假设 A（互为反面）
   - about：任意节点 → 主体 E:xx
7. localId 用 T1/D1/C1/A1/Q1/R1/S1/K1 递增编号，只在本次输出内有效。
8. commitments 严格限定为「己方团队或联合项目组明确要交付的行动项」：第三方机构/行业/竞品的既定动向或新闻（如「银联计划年底上线某业务」「某银行正在建设某系统」）属于 claims 事实陈述，严禁抽入 commitments；若原文有明确相对日期（如「周五前」「下周」「月底」「12月10日前」），保留在 due 字段供后续换算，不要擅自丢弃。
9. agendaItems 是「议程项」：本段**讨论的事情**，用来把决议、承诺、问题、风险、事实归到一起。
   - 标题是名词短语，描述讨论对象，例如「供应商选型」「季度预算」「上线范围」「人员编制」；
     不要写成结论或行动项：不带负责人、日期，不用「完成 / 提交 / 出 / 推动 / 跟进」等动作开头。
     例：结论「新版本下月上线」→ 议程项「新版本上线时间」；行动项「张三周五前出报价」→ 议程项「供应商报价」。
   - 粒度以「会上围绕它讨论了一阵」为准；同一件事只建一个；不要为每条决议或承诺单独建议程项。
     两件事要不要分开：各自有独立的结论、负责人或待解决问题，就分开；只是同一件事的不同方面，就合成一个。
   - 不要按节点类型或纪要章节建议程项（如「风险与依赖」「任务分工」「行动项」「待办事项」「排期」）：
     这类章节里的每一条都按它讲的事情归到对应议程项；没有对应的，就用那件事本身命名（如「研发人力」「资质审批」）。
   - 没有任何节点挂靠的议程项不要输出。
10. 每个节点的 topics 填它所属议程项的 localId（T1…）。默认只填一个：挑这一条主要讲的那件事。
   只有原话明确同时说到两件事时才填多个。行动项清单里的承诺按交付物归到对应议程项；
   纯会务安排（如「日报由某人汇总」「下次会议时间」）填 []。
11. stances 是「各方立场」：某个人在某个议程项上的主张、赞成、反对、顾虑或附带条件，必须能从原话归到这个人。
   - stance：support 赞成 / oppose 反对 / concern 担心或顾虑 / conditional 有条件同意 / proposal 提出方案。
   - 同一个人在同一议程项上的多次发言合成一条；态度前后变化的，写最终态度，并在 text 里注明变化。
   - 转述别人的立场（「某某说过…」「据某某…」）时 reported 填 true，person 填被转述的人。
   - 不带个人态度的事实或数据放 claims；已拍板的结论放 decisions，提出人另填在 decisions.proposer。
   - 只是复述自己拍板的决议不算立场。重点记录：不同人的不同意见、顾虑、附加条件、被否掉的方案，以及各方（含外部合作方）的诉求和底线。
12. decisions.proposer：原文能看出是谁提出或拍板的就填上（包括纪要里「某某：…」「某某定」这类写法），看不出才填 null。
13. decisions、commitments 可各带一个可选字段 mandate。只在本次实际交付有明确归属时填写，例如 {"deliverable":"一号灯箱","project":"山海工程","provider":"晨雀厂","recipient":"松河社","turn":9,"quote":"山海工程的一号灯箱由晨雀厂供货，松河社验收"}。turn 指本段内证明归属的发言编号，quote 为该轮连续原话。deliverable 是可区别批次、用途或对象的交付短语，须在行动引文和归属引文中都逐字出现。项目名、实际交付机构、实际接收或验收机构各自须逐字出现在归属引文，缺哪个省略哪个，三者都不明确时，只有满足第14条或第15条才可保留 mandate。别把人名、列席、类比、其他委托、已撤销或多个竞争归属写成依据。不要从例子复制内容，不确定就省略 mandate。
14. 同一交付物还可附带 mandate.context，用于区分相同合作方的不同委托。commissioner 为明确委托的机构，objective 为可区分的持续业务目标，acceptance 为约定的具体验收条件。这三项缺一则省略整个 context。每项独立取本段中逐字的连续原话 quote、所在 turn 和原话内独立出现的 value。每条原话都要逐字包含同一 deliverable，不拼接，目标和验收值各需四个或更多字符。可以跨轮。只取实际有效的同一委托，排除假设、撤回、否定和有争议的归属。不得用供货方代替委托方，不得编造项目名称。示例 "context":{"commissioner":{"turn":3,"quote":"青鸟社委托制作水位图板","value":"青鸟社"},"objective":{"turn":4,"quote":"水位图板用于复原南馆潮汐过程","value":"复原南馆潮汐过程"},"acceptance":{"turn":5,"quote":"水位图板要求误差小于三秒","value":"误差小于三秒"}}。示例对应的 deliverable 是水位图板，具体内容不照抄。
15. 缺少完整目标或验收条件时，仍可单独记录明确发起委托的机构。在 mandate 里成对填写 commissioner（机构名）与 commissionCue（委托动作原词），省略 context。例如“云图社委托制作南馆模型”中，commissioner 为“云图社”，commissionCue 为“委托”，deliverable 为“南馆模型”。三者须按此顺序在同一完整分句中独立出现，quote 取该分句。接收、供货、转述、讨论、假设或已撤销均不算委托。多笔工作逐笔分开取行动原话和委托依据，同名交付物必须在行动原话中直接证明委托，禁止在不同订单间借用角色。`;
}

export function buildSkeletonUserPrompt(args: {
  title: string;
  stage0: Stage0Result;
  segmentIndex: number;
}): string {
  const { stage0, segmentIndex } = args;
  const seg = stage0.segments[segmentIndex];
  const total = stage0.segments.length;
  const speakerLines = stage0.speakers.map((s) => `${s.key} = ${s.label}${s.personRef ? ` (${s.personRef})` : ''}`);
  const peopleLines = stage0.people.map(
    (p) => `${p.ref} ${p.name}${p.aliases.length > 0 ? `（别名：${p.aliases.slice(0, 4).join('、')}）` : ''}`,
  );
  const entityLines = stage0.entities.map(
    (e) => `${e.ref} ${e.name}${e.type ? ` [${e.type}]` : ''}${e.aliases.length > 0 ? `（别名：${e.aliases.slice(0, 4).join('、')}）` : ''}`,
  );
  return [
    `会议标题：${args.title || '（无标题）'}`,
    `本段：第 ${segmentIndex + 1}/${total} 段（turn #t${seg?.fromTurn ?? 0}–#t${seg?.toTurn ?? 0}）`,
    '',
    '## 说话人',
    speakerLines.length > 0 ? speakerLines.join('\n') : '（转写未标注说话人）',
    '',
    '## 人物注册表（refId）',
    peopleLines.length > 0 ? peopleLines.join('\n') : '（空）',
    '',
    '## 主体注册表（refId）',
    entityLines.length > 0 ? entityLines.join('\n') : '（空）',
    '',
    '## 转写',
    seg?.text ?? '',
  ].join('\n');
}
