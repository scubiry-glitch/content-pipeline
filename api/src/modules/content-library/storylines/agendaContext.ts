import type { Evidence } from './aggregation.js';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const generic =
  /^(?:业务|流程|数据|工作|沟通|讨论|问题|执行|安排|方案|进展|合作|项目|确认|评审|需求|对接|产品|平台|计划|管理|推进|机制|标准|阶段|整体|设计|模式|上线|后续|目标|会议|分析|当前|技术|系统)$/;

// 只从同场不同议程标题提取共同上下文。相同标题多次出现不增加支持度。
function terms(title: string) {
  const words = [...segmenter.segment(title)].map((w) => w.segment);
  const found = new Set<string>();
  for (const [i, word] of words.entries()) {
    // ICU 有时会将双字业务词断成两个单字。
    const term = word.length === 1 && words[i + 1]?.length === 1 ? word + words[i + 1] : word;
    if (/^\p{Script=Han}{2,6}$/u.test(term) && !generic.test(term)) found.add(term);
  }
  return found;
}

export function agendaContexts(nodes: Evidence[]) {
  const meetings = new Map<string, Set<string>>();
  for (const n of nodes) {
    if (!n.meetingId || n.project || n.projectConflict || !n.agenda) continue;
    if (!meetings.has(n.meetingId)) meetings.set(n.meetingId, new Set());
    meetings.get(n.meetingId)!.add(n.agenda.normalize('NFKC').trim());
  }
  const result = new Map<string, string>();
  for (const [id, titles] of meetings) {
    if (titles.size < 2) continue;
    const counts = new Map<string, number>();
    for (const title of titles) for (const term of terms(title)) counts.set(term, (counts.get(term) ?? 0) + 1);
    const strongest = [...counts].filter(([, count]) => count * 2 > titles.size);
    if (strongest.length === 1) result.set(id, strongest[0][0]);
  }
  return result;
}

export function contextObject(label: string, context: string) {
  if (
    !/^\p{Script=Han}{4,12}$/u.test(label) ||
    /^(?:当前|目前|后续|双方|发给|跟进|对方|跑通|尽快|能够)|(?:还是|或者|进行|以及|可能|需要)$/.test(label)
  )
    return false;
  const [first] = segmenter.segment(label);
  if (first.segment.length === 1 && !label.startsWith(context)) return false;
  const rest = label.replace(context, '');
  return rest.length >= 2 && !generic.test(label) && terms(label).size > 0;
}
