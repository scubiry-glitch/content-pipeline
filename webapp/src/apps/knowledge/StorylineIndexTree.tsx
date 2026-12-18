import { buildStorylineIndex, type StorylineIndexEntry } from './storylinesModel';
import type { Card } from './storiesApi';
import { growthNames, type Growth } from './graphApi';
import './storyline-index.css';

export interface StorylineIndexTreeProps {
  cards: readonly Card[];
  describe?: (card: Card) => string | undefined;
  selectedKey: string;
  onSelect: (key: string) => void;
}

// 只统计当前目录已加载的条目，避免把分页小计误读为全库总数。
function Tally({ lines, evidence, subject = false }: { lines: number; evidence: number; subject?: boolean }) {
  const label = `已加载 ${lines} 条故事线，${evidence} 份证据`;
  return (
    <span className={subject ? 'kb-subject-tally' : 'kb-objective-tally'} title={label} aria-label={label}>
      {lines}{subject && ' 线'} · {evidence}
    </span>
  );
}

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
          <div className="kb-subject-heading">
            <h3 title={group.subject}>{group.subject}</h3>
            <Tally subject evidence={group.total}
              lines={group.objectiveGroups.reduce((n, o) => n + o.entries.length, group.directEntries.length)} />
          </div>
          {group.directEntries.map(row)}
          {group.objectiveGroups.map((objective) => (
            <div key={objective.label} className="kb-story-objective">
              <div className="kb-objective-heading">
                <h4 title={objective.label}>{objective.label}</h4>
                <Tally lines={objective.entries.length}
                  evidence={objective.entries.reduce((n, e) => n + e.memberCount, 0)} />
              </div>
              {objective.entries.map(row)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
