import { createContext } from 'react';

// 研讨入口：卡片把议题、材料和主理人交给频道里的研讨抽屉。
// 材料是一场会议（后端读原文）或卡片原文；为空时由用户在抽屉里补充背景。
export type DiscussSource =
  | { kind: 'meeting'; meetingId: string; focus?: { kind: string; title: string; text?: string } }
  | { kind: 'note'; origin: string; title: string; text: string };
export type DiscussTarget = { topic: string; source: DiscussSource | null; lead: string | null; label: string };

export const DiscussContext = createContext<((t: DiscussTarget) => void) | null>(null);

type ItemLike = {
  kind: string; title: string; detail: string; meeting: string | null; meetingId?: string;
  decisions?: string[]; answers?: Array<{ name: string; text: string }>; lead: { id: string } | null;
};
type TopicLike = {
  title: string; action: string; mechanism: string; counterClaim: string; lossIfWrong: string;
  responsible: string; lead: { id: string } | null;
};

const SOURCE_LABEL: Record<string, string> = {
  question: '未决问题', tension: '张力', assumption: '关键前提', risk: '风险', insight: '对我行启示', ask: '会议追问',
};

/** 议题卡 → 研讨入口：有会议的按会议原文研讨，其余用卡片原文 */
export function targetOfItem(item: ItemLike): DiscussTarget {
  const kind = SOURCE_LABEL[item.kind] ?? '议题';
  const text = [
    item.detail,
    ...(item.decisions ?? []).map(d => '支撑的决策：' + d),
    ...(item.answers ?? []).map(a => a.name + '：' + a.text),
  ].filter(Boolean).join('\n');
  // 卡片标题可能截断过（日报启示），研讨问题用完整原文
  const topic = item.title.endsWith('…') && item.detail.startsWith(item.title.slice(0, -1)) ? item.detail.slice(0, 300) : item.title;
  const source: DiscussSource = item.meetingId
    ? { kind: 'meeting', meetingId: item.meetingId, focus: { kind, title: item.title, text: text || undefined } }
    : { kind: 'note', origin: item.kind === 'insight' ? '日报' : '会议' + kind, title: topic, text: text || topic };
  return { topic, source, lead: item.lead?.id ?? null, label: item.meeting ? kind + ' · ' + item.meeting : kind };
}

/** 深度研究选题 → 研讨入口 */
export function targetOfTopic(t: TopicLike): DiscussTarget {
  const text = [
    ['行动', t.action], ['机制', t.mechanism], ['分歧', t.counterClaim], ['误判代价', t.lossIfWrong], ['负责', t.responsible],
  ].filter(([, v]) => v).map(([k, v]) => k + '：' + v).join('\n');
  return { topic: t.title, source: { kind: 'note', origin: '深度研究', title: t.title, text: text || t.title }, lead: t.lead?.id ?? null, label: '深度研究' };
}
