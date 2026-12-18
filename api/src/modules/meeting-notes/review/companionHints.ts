import type { readIdentitySource } from './identitySource.js';
import { key, turnsFor } from './speakerRetrieval.js';

export interface CompanionHint {
  name: string;
  time?: string;
  line: number;
  text: string;
}

// 同处一地只支持出席线索，不能用来推断是谁在发言。
const together =
  /(?:^|[，。！？；,;!\s])(?:现在|目前|这会儿)?我(?:现在|目前|这会儿)?(?:跟|和|与)(?:那个)?([\u4e00-\u9fa5]{2,4}?)(?:现在|目前|也|都|刚好)?在(?:一起|一块儿?|同一个会议室|一个会议室)(?:了|呢|哈)?(?=[，。！；,;!]|$)/gu;
const generic =
  /^(?:这个|那个|大家|我们|你们|他们|她们|对方|别人|同事|同学|客户|领导|朋友|现在|目前|这边|那边)|[他她你我没不也还都和跟]|(?:团队|公司|部门|项目|老师|经理|总|处长|主任)$/u;
const otherTime =
  /昨天|前天|刚才|刚刚|上午|下午|早上|晚上|之前|上次|那天|当时|周末|明天|下次|一会|等会|到时|如果|假如|说过|他说|她说|转述|是否|是不是|没有|没在|不在/;

export function companionHints(doc: ReturnType<typeof readIdentitySource>, label: string) {
  if (!doc.lines.some((line) => /我.{0,4}[跟和与].{2,10}在(?:一|同)/u.test(line))) return [];
  const results = new Map<string, CompanionHint>();
  const target = key(label);
  for (const turn of turnsFor(doc, label)) {
    if (key(turn.speaker) !== target) continue;
    for (const m of turn.text.matchAll(together)) {
      const name = m[1];
      if (generic.test(name) || target.includes(name)) continue;
      const before =
        turn.text
          .slice(0, m.index)
          .split(/[。！？!?]/)
          .pop() ?? '';
      if (otherTime.test(before)) continue;
      const header = doc.lines[turn.headerLine ? turn.headerLine - 1 : turn.line - 1];
      const above = doc.lines[turn.line - 2]?.trim();
      const stamp = header?.includes(label) ? header : above?.startsWith(label) ? above : '';
      const time = stamp.match(/\d{1,3}:\d\d:\d\d/)?.[0];
      const start = Math.max(0, m.index - 28);
      results.set(name + turn.line, {
        name,
        line: turn.line,
        time,
        text: turn.text.slice(start, m.index + m[0].length + 60),
      });
    }
  }
  return [...results.values()];
}
