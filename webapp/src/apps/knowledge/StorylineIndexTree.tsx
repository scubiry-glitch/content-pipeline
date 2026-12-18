import { buildStorylineIndex, type StorylineIndexEntry } from './storylinesModel';
import type { Card } from './storiesApi';
import { growthNames, type Growth } from './graphApi';

export interface StorylineIndexTreeProps {
  cards: readonly Card[];
  describe?: (card: Card) => string | undefined;
  selectedKey: string;
  onSelect: (key: string) => void;
}

/** 一个索引展示主体、目标组和故事线。数字只表示该行的证据数量。 */
export function StorylineIndexTree({ cards, selectedKey, onSelect, describe }: StorylineIndexTreeProps) {
  const groups = buildStorylineIndex(cards);
  const hints = describe && new Map(cards.map(card => [card.key, describe(card)]));
  const row = (entry: StorylineIndexEntry) => {
    const status = entry.status === 'dirty' ? '归属待核' : growthNames[entry.status as Growth] ?? entry.status;
    const hint = hints?.get(entry.key);
    const label = `${entry.label} · ${status} · ${entry.memberCount} 份证据` + (hint ? ` · ${hint}` : '');
    return (
      <button
        key={entry.key}
        type="button"
        onClick={() => onSelect(entry.key)}
        aria-current={entry.key === selectedKey ? 'true' : undefined}
        className="kb-tree-row"
        data-story-key={entry.key}
        data-status={entry.status}
        title={label}
        aria-label={label}
      >
        <span className="kb-story-name">{entry.label}</span>
        <span aria-hidden="true" className="kb-story-count">{entry.memberCount}</span>
      </button>
    );
  };

  return (
    <div className="kb-story-tree">
      {groups.map((group) => (
        <div key={group.subject} className="kb-story-subject">
          <h3>{group.subject}</h3>
          {group.directEntries.map(row)}
          {group.objectiveGroups.map((objective) => (
            <div key={objective.label} className="kb-story-objective">
              <h4>{objective.label}</h4>
              {objective.entries.map(row)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
