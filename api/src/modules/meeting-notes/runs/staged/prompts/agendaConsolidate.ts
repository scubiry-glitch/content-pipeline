// runs/staged/prompts/agendaConsolidate.ts — Stage 1 议程项整理 prompt（ADR-007 G6.1）
//
// 分段抽取后各段对同一件事的叫法不同，按标题相似度合并不住。这里用一次小调用整理：
// 输入只有议程项标题 + 每项几条节点摘要（不含转写），输出合并分组与最终名称。

export const AGENDA_CONSOLIDATE_PROMPT_VERSION = 'agenda-consolidate@v1';

export interface AgendaDigest {
  id: string;
  title: string;
  samples: string[];
}

export function buildAgendaConsolidateSystemPrompt(): string {
  return `你是会议议程整理器。下面是同一场会议分段抽取出的「议程项」（会上讨论的事情），各段可能对同一件事用了不同名字，也可能切得过细。
请把指同一件事的议程项合并，并给每组起最终名称。只输出 JSON，不要解释。

## 输出格式
{"groups":[{"title":"最终名称（名词短语，≤16字）","members":["T01","T05"]}]}

## 规则
1. 每个输入 id 必须恰好出现在一个组里；不能丢，也不能重复。
2. 合并标准：讨论的是同一个对象、同一组结论或同一个待解决问题，就合并（例如「新车贴息价格」「贴息费率谈判」）；
   各自有独立的结论、负责人或待解决问题，就分开。拿不准时看每项下的节点摘要。
3. 名称描述讨论对象，不写结论或行动：不带负责人、日期，不用「完成 / 推动 / 跟进」等动作开头；
   不要用节点类型或章节名命名（如「风险与依赖」「任务分工」「行动项」）。
4. 不要为了凑数合并无关的事；只有一项的组照样输出。`;
}

export function buildAgendaConsolidateUserPrompt(args: { title: string; items: AgendaDigest[] }): string {
  const lines = args.items.map((it) =>
    [`${it.id} ${it.title}`, ...it.samples.map((s) => `   - ${s}`)].join('\n'),
  );
  return [`会议标题：${args.title || '（无标题）'}`, '', '## 议程项（id 标题，下附该项的节点摘要）', ...lines].join('\n');
}
