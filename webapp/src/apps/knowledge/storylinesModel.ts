// webapp/src/apps/knowledge/storylinesModel.ts
// A3.4 故事线列表（专题 / 时间流）与详情 8 视图模型
import type { GraphLineSummary } from './graphModel';
import type { KnowledgeSourceKind } from './pivotModel';

export type StorylineListMode = 'topic' | 'stream';

export type StorylineDetailTabKey =
  | 'overview'
  | 'timeline'
  | 'causality'
  | 'members'
  | 'fiveW2H'
  | 'consensus'
  | 'factCheck'
  | 'relatedDocs';

export const STORYLINE_DETAIL_TABS: ReadonlyArray<{ key: StorylineDetailTabKey; label: string }> = [
  { key: 'overview', label: '概览' },
  { key: 'timeline', label: '时间线' },
  { key: 'causality', label: '因果图' },
  { key: 'members', label: '节点管理' },
  { key: 'fiveW2H', label: '5W2H' },
  { key: 'consensus', label: '共识分歧' },
  { key: 'factCheck', label: '事实核查' },
  { key: 'relatedDocs', label: '相关文档' },
];

export interface StorylineMemberItem {
  kind: KnowledgeSourceKind;
  id: string;
  title?: string;
  at?: string | null;
  origins?: string[];
  role?: string;
  pinned?: boolean;
  enrichment?: {
    fiveW2H?: Record<string, unknown>;
    factCheck?: Record<string, unknown>;
    consensusMap?: Record<string, unknown>;
  } | null;
}

export interface StorylineOriginItem {
  key: string;
  label?: string;
  [k: string]: unknown;
}

export interface StorylineDetailData extends GraphLineSummary {
  members: StorylineMemberItem[];
  origins: StorylineOriginItem[];
}

export interface StorylineGoalView {
  line_key: string;
  goal: string;
  confirmed: boolean;
  source: 'auto' | 'manual';
  updated_at: string;
}

export interface StorylineCausalEdge {
  from: string;
  to: string;
  relation?: string;
  gapDays?: number;
  lineKey?: string;
}

export interface StorylineConsensusItem {
  topic?: string;
  stance?: string;
  summary?: string;
  source?: string;
}

const STREAM_PRIORITY: Record<string, number> = {
  active: 0,
  new: 1,
  okr_candidate: 2,
  anchor_candidate: 3,
  dirty: 4,
  split_review: 5,
  stable: 6,
  archived: 7,
};

export function sortStorylines(lines: readonly GraphLineSummary[], mode: StorylineListMode): GraphLineSummary[] {
  return [...lines].sort((a, b) => {
    if (mode === 'stream') {
      const pa = STREAM_PRIORITY[a.status] ?? 9;
      const pb = STREAM_PRIORITY[b.status] ?? 9;
      if (pa !== pb) return pa - pb;
      if (b.memberCount !== a.memberCount) return b.memberCount - a.memberCount;
      return b.signal.score5 - a.signal.score5;
    }
    // 专题模式：达标与高分厚证据优先
    if (a.content.qualified !== b.content.qualified) return a.content.qualified ? -1 : 1;
    if (b.signal.score5 !== a.signal.score5) return b.signal.score5 - a.signal.score5;
    if (b.memberCount !== a.memberCount) return b.memberCount - a.memberCount;
    return a.label.localeCompare(b.label, 'zh');
  });
}

export function sortStorylineMembersByTime(members: readonly StorylineMemberItem[]): StorylineMemberItem[] {
  return [...members].sort((a, b) => {
    const ta = a.at ? Date.parse(a.at) : Number.POSITIVE_INFINITY;
    const tb = b.at ? Date.parse(b.at) : Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}
