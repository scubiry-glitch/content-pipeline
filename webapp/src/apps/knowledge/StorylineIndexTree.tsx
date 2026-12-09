// webapp/src/apps/knowledge/StorylineIndexTree.tsx
// 故事线工作区 · 左栏紧凑索引（图谱树的导航形态）：主体 → 目标组 → 线（ADR-006 A3.4）
// 层次语言：主体强调行（衬线+计数胶囊）→ O 组导轨线（indigo 胶囊）→ 线行（缩进+选中左竖条）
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
        width: 6,
        height: 6,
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
  const selected = entry.key === selectedKey;
  return (
    <button
      key={entry.key}
      type="button"
      onClick={() => onSelect(entry.key)}
      aria-current={selected ? 'true' : undefined}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        width: '100%',
        padding: selected ? '4px 8px' : '3px 8px',
        paddingRight: 8 + indent,
        border: 'none',
        borderLeft: selected ? '2px solid var(--kb-sage, #4F7A65)' : '2px solid transparent',
        borderRadius: 6,
        background: selected ? 'var(--kb-sage-soft, rgba(79,122,101,0.12))' : 'transparent',
        color: dim ? 'var(--kb-ink-2, #4A5561)' : 'var(--kb-ink, #1B242B)',
        font: 'inherit',
        fontSize: dim ? 11.5 : 12,
        fontWeight: selected ? 600 : 400,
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
      {groups.map((group, gi) => (
        <div
          key={group.subject}
          style={{
            marginBottom: 10,
            ...(gi > 0 ? { borderTop: '1px dashed var(--kb-line, #DDD8CC)', paddingTop: 10 } : null),
          }}
        >
          {/* 主体行：衬线加重 + 计数胶囊，与线行拉开一级 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              padding: '3px 8px 6px',
            }}
          >
            <span
              aria-hidden
              style={{ flexShrink: 0, width: 4, height: 12, borderRadius: 2, background: 'var(--kb-accent, #C25E3B)', opacity: 0.75 }}
            />
            <span
              style={{
                fontFamily: 'var(--kb-font-serif, Georgia, serif)',
                fontWeight: 700,
                fontSize: 13,
                letterSpacing: '0.02em',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {group.subject}
            </span>
            <span
              style={{
                marginLeft: 'auto',
                flexShrink: 0,
                fontSize: 10,
                fontVariantNumeric: 'tabular-nums',
                color: 'var(--kb-ink-2, #4A5561)',
                padding: '1px 7px',
                borderRadius: 999,
                background: 'var(--kb-surface, #fff)',
                border: '1px solid var(--kb-line-soft, #EAE6DB)',
              }}
            >
              {group.directEntries.length + group.objectiveGroups.reduce((n, o) => n + o.entries.length, 0)} 线 · {group.total}
            </span>
          </div>
          {group.directEntries.map((entry) => entryRow(entry, selectedKey, onSelect, 14))}
          {group.objectiveGroups.map((og) => (
            <div
              key={og.label}
              style={{
                marginLeft: 12,
                borderLeft: '1px solid var(--kb-line, #DDD8CC)',
                paddingLeft: 6,
                marginTop: 2,
              }}
            >
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  margin: '3px 0 2px',
                  padding: '2px 9px',
                  borderRadius: 999,
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: 'var(--kb-indigo, #395B8A)',
                  background: 'var(--kb-indigo-soft, rgba(57,91,138,0.06))',
                  border: '1px solid var(--kb-indigo-soft, rgba(57,91,138,0.22))',
                }}
              >
                {og.label}
                <span style={{ fontWeight: 400, fontVariantNumeric: 'tabular-nums' }}>
                  {og.entries.length} · {og.entries.reduce((n, e) => n + e.memberCount, 0)}
                </span>
              </div>
              {og.entries.map((entry) => entryRow(entry, selectedKey, onSelect, 16))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
