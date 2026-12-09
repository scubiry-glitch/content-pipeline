// webapp/src/apps/knowledge/StorylineIndexTree.tsx
// 故事线工作区 · 左栏紧凑索引（图谱树的导航形态）：主体 → 目标组 → 线（ADR-006 A3.4）
import { buildStorylineIndex, type StorylineIndexEntry } from './storylinesModel';

const STATUS_COLOR: Record<string, string> = {
  new: 'var(--kb-amber, #B87B22)',
  active: 'var(--kb-sage, #4F7A65)',
};

export interface StorylineIndexTreeProps {
  cards: readonly {
    key: string;
    label: string;
    subjectNames: string[];
    memberCount: number;
    status: string;
  }[];
  selectedKey: string;
  onSelect: (key: string) => void;
}

/** 状态微标：新芽/活跃着色，稳定不着色（视觉降噪）。 */
function statusDot(status: string): React.ReactNode {
  const color = STATUS_COLOR[status];
  if (!color) return null;
  return (
    <span
      aria-hidden
      style={{
        flexShrink: 0,
        width: 7,
        height: 7,
        borderRadius: '50%',
        background: color,
      }}
    />
  );
}

function entryRow(
  entry: StorylineIndexEntry,
  selectedKey: string,
  onSelect: (key: string) => void,
  indent: number,
): React.ReactNode {
  const dim = entry.status === 'stable';
  return (
    <button
      key={entry.key}
      type="button"
      onClick={() => onSelect(entry.key)}
      aria-current={entry.key === selectedKey ? 'true' : undefined}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        width: '100%',
        padding: '3px 8px',
        paddingRight: 8 + indent,
        border: 'none',
        borderRadius: 6,
        background: entry.key === selectedKey ? 'var(--kb-sage-soft, rgba(79,122,101,0.12))' : 'transparent',
        color: dim ? 'var(--kb-ink-2, #4A5561)' : 'var(--kb-ink, #1B242B)',
        font: 'inherit',
        fontSize: 12,
        textAlign: 'left',
        cursor: 'pointer',
        opacity: dim ? 0.72 : 1,
      }}
    >
      {statusDot(entry.status)}
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.label}</span>
      <span style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 10, fontVariantNumeric: 'tabular-nums', color: 'var(--kb-ink-3, #6b7280)' }}>
        {entry.memberCount}
      </span>
    </button>
  );
}

export function StorylineIndexTree({ cards, selectedKey, onSelect }: StorylineIndexTreeProps) {
  const groups = buildStorylineIndex(cards);
  if (groups.length === 0) {
    return <div style={{ padding: '8px 4px', fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>暂无故事线。</div>;
  }
  return (
    <div>
      {groups.map((group) => (
        <div key={group.subject} style={{ marginBottom: 6 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 6,
              padding: '5px 8px 2px',
              fontFamily: 'var(--kb-font-serif, Georgia, serif)',
              fontWeight: 700,
              fontSize: 12.5,
            }}
          >
            {group.subject}
            <span style={{ marginLeft: 'auto', fontWeight: 400, fontSize: 10, fontVariantNumeric: 'tabular-nums', color: 'var(--kb-ink-3, #6b7280)' }}>
              {group.directEntries.length + group.objectiveGroups.reduce((n, o) => n + o.entries.length, 0)} 线 · {group.total}
            </span>
          </div>
          {group.directEntries.map((entry) => entryRow(entry, selectedKey, onSelect, 14))}
          {group.objectiveGroups.map((og) => (
            <div key={og.label}>
              <div
                style={{
                  padding: '3px 8px 1px',
                  paddingLeft: 14,
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--kb-indigo, #395B8A)',
                }}
              >
                {og.label}
                <span style={{ marginLeft: 6, fontWeight: 400, fontSize: 10, color: 'var(--kb-ink-3, #6b7280)' }}>
                  {og.entries.length} · {og.entries.reduce((n, e) => n + e.memberCount, 0)}
                </span>
              </div>
              {og.entries.map((entry) => entryRow(entry, selectedKey, onSelect, 28))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
