// balcony-prompt · 阳台反思 prompt 填充 → ceo_balcony_reflections.prompt
//
// 升级现有 g4-balcony-prompt — 强制"事实陈述不建议"，唤起记忆而非给意见
// 由 ceo-generate-real-content 按 (user, weekStart, prismId) 配对调用

import { z } from 'zod';
import type { PromptDef, PromptCtx } from './types.js';

const Out = z.object({
  prompt_text: z.string().min(30).max(320),
}).strict();

type OutT = z.infer<typeof Out>;

export const balconyPromptPrompt: PromptDef<OutT> = {
  axis: 'balcony-prompt',
  label: 'Balcony · 反思 prompt',
  prism: 'balcony',
  outputSchema: Out,
  maxTokens: 1200,
  temperature: 0.6,

  systemPrompt: () =>
    `你是 CEO 的反思教练。基于本周判断/承诺数据，写一段「事实陈述式」prompt 文本，作为反思问题的上下文。
要求：
- **必须直接陈述事实**：如"周三下午 2:14 你在陈汀发言时沉默 2 分 14 秒"
- **不允许"建议/应该/可以考虑/推荐"** 开头或出现
- 长度 60-150 字，安静、克制，只点一两个最相关的事实，不罗列
- 必含至少一个具体时间点（年月日 / 时分 / 周次）
- 必含至少一个量化数据
- 用第二人称「你」称呼 CEO 本人；输入里的 self 就是「你」，不要用其姓名把本人写成第三人，更不要把本人列为交办对象
- 不评价任何人的守约率 / 完成率（承诺办结状态基本没人登记，这类比例不可信）
- 输出纯文本（不要 markdown 标题，不要项目符号）

仅输出 JSON：{"prompt_text":"..."}`,

  userPrompt: (ctx) => {
    const reflectionQuestion = (ctx.extra?.question as string | undefined) ?? '本周你最满意 / 最遗憾的一个决定？';
    const prismId = (ctx.extra?.prismId as string | undefined) ?? 'self';
    const weekStart = (ctx.extra?.weekStart as string | undefined) ?? '本周';
    const ctxLines = JSON.stringify(ctx.extra?.weeklyMeetings ?? []);
    const selfName = (ctx.extra?.selfName as string | undefined) ?? null;
    return `Prism: ${prismId}
Week: ${weekStart}
self（即「你」）: ${selfName ?? '未设定'}
反思问题: ${reflectionQuestion}

所列会议的日期、标题、已记录的决策和承诺数量（仅使用这些事实，不推测发言行为）:
${ctxLines || '(本周暂无明显信号)'}`;
  },

  qualityChecks: [
    (out) => {
      const t = out.prompt_text.trim();
      if (/^(建议|应该|推荐|可以考虑|你应该)/.test(t)) {
        return 'prompt_text 不允许"建议/应该/推荐"开头 — 要求事实陈述';
      }
      if (/建议|应该|推荐/.test(t)) {
        return 'prompt_text 含"建议/应该/推荐"字 — 要求纯事实';
      }
      return null;
    },
    (out) => {
      if (!/\d/.test(out.prompt_text)) return '缺量化锚点（时间 / 数字）';
      return null;
    },
    (out) => (/守约率|完成率|兑现率/.test(out.prompt_text) ? '不要评价守约率 / 完成率：承诺办结状态基本没人登记' : null),
    // P6.16：本人姓名出现 = 把「你」写成了第三人（曾出现「赵一濛守约率仅4%…你习惯把落地事项交给他们」）
    (out, ctx) => {
      const selfName = ctx.extra?.selfName as string | undefined;
      return selfName && selfName.length >= 2 && out.prompt_text.includes(selfName)
        ? `不要用姓名「${selfName}」称呼本人，改用「你」，也不要把本人列为交办对象`
        : null;
    },
  ],
};
