// prompts/summaryReconcile.ts — 纪要对账（G6.2）
//
// 同一场会议既有逐字稿又有会后纪要时：Stage 1 只从逐字稿抽取（发言、立场、原话都以逐字稿为准），
// 之后用这一次调用把纪要逐条对照已抽出的节点，输出三类结果：
//   covered    纪要要点已被某些节点表达
//   additions  纪要里有、节点里没有的内容（补漏）
//   conflicts  纪要说法与节点矛盾（已决 vs 未决、日期 / 数字 / 负责人不同）

export const SUMMARY_RECONCILE_PROMPT_VERSION = 'summary-reconcile@v1';

export interface ReconcileNodeDigest {
  id: string;
  kind: 'decision' | 'commitment' | 'assumption' | 'question' | 'risk' | 'claim';
  text: string;
  topic: string | null;
  person?: string | null;
  due?: string | null;
}

export interface ReconcileAgendaDigest {
  id: string;
  title: string;
}

const KIND_LABEL: Record<ReconcileNodeDigest['kind'], string> = {
  decision: '决议',
  commitment: '承诺',
  assumption: '假设',
  question: '未决问题',
  risk: '风险',
  claim: '事实',
};

export function buildSummaryReconcileSystemPrompt(): string {
  return `你在核对同一场会议的两份材料：
A. 从逐字稿抽出的结构化节点（每条有 ID、类型、所属议程项）；
B. 会后整理的纪要（整理者写的，不是发言原文）。

任务：把纪要里每一个实质要点（结论、分工 / 待办、未决问题、风险、事实与数据）对照 A，归入下面三类之一。

1. covered：A 里已有节点表达了同一件事（措辞不同也算）。给出纪要原文片段和对应节点 ID。
2. additions：A 里没有的内容。按类型输出新节点：
   - kind 取 decision / commitment / question / risk / claim
   - decision 写结论本身；commitment 写「谁 做什么」，owner 填人名，due 填纪要里写的时间；question 写还没定的事；risk 写风险；claim 写事实或数据
   - topic 填最贴近的 A 议程项 ID；都不贴近时填 null，并在 newTopic 里写一个名词短语作为新议程项标题
   - quote 必须是纪要原文里连续的一段（不改字），能证明这条内容
3. conflicts：纪要的说法和 A 的某个节点矛盾，例如纪要写「已确定」而 A 是未决问题、日期 / 数字 / 负责人不同、纪要写了相反的结论。给出节点 ID、纪要原文片段、一句话说明差异。

规则：
- 只处理实质要点。会议标题、时间地点、参会人名单、章节标题、客套话、与议题无关的个人隐私（健康、家庭等）都不输出。
- 一个纪要要点只归一类。既被覆盖又有新增细节（如补了负责人或截止时间）时归 covered，在 detail 里写补充的细节。
- decision 只收纪要明确写成结论 / 决定 / 确定的内容；「提出」「建议」「设想」类写成 claim，并保留是谁提出的。
- 纪要自己注明「会上未提及」「需确认来源」等的内容，照样可以作为 additions，并保留这句说明。
- 不要编造纪要里没有的内容，不要输出 A 里已有的内容。
- 只输出 JSON，不要任何解释。

输出格式：
{"covered":[{"quote":"纪要原文","nodeIds":["D01"],"detail":null}],
 "additions":[{"kind":"commitment","text":"…","owner":"张三","due":"9月11日","topic":"T02","newTopic":null,"quote":"纪要原文"}],
 "conflicts":[{"nodeId":"Q03","quote":"纪要原文","note":"纪要写已确定 X，逐字稿里仍在讨论"}]}`;
}

export function buildSummaryReconcileUserPrompt(input: {
  title: string;
  agenda: ReconcileAgendaDigest[];
  nodes: ReconcileNodeDigest[];
  summary: string;
}): string {
  const agenda = input.agenda.map((a) => `${a.id} ${a.title}`).join('\n') || '（无）';
  const nodes = input.nodes
    .map((n) => {
      const extra = [n.person ? `人：${n.person}` : '', n.due ? `截止：${n.due}` : ''].filter(Boolean).join('，');
      return `${n.id} [${n.topic ?? '-'}] ${KIND_LABEL[n.kind]}：${n.text}${extra ? `（${extra}）` : ''}`;
    })
    .join('\n') || '（无）';
  return `会议：${input.title}

## A-议程项
${agenda}

## A-节点
${nodes}

## B-纪要
${input.summary}`;
}
