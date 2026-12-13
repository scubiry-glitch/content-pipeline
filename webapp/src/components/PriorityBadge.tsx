import { ArrowUpDown } from 'lucide-react';
import { calculatePriority, getPriorityStyle } from '../utils/priority';
import type { Task } from '../types';
import './PriorityBadge.css';

interface PriorityBadgeProps {
  task: Task;
  showScore?: boolean;
  showTooltip?: boolean;
}

export function PriorityBadge({ task, showScore = false, showTooltip = true }: PriorityBadgeProps) {
  const priority = calculatePriority(task);
  const style = getPriorityStyle(priority.level);

  return (
    <div
      className="priority-badge-wrapper"
      title={showTooltip ? `优先级: ${style.label}\n原因: ${priority.reason}${showScore ? `\n分数: ${priority.score}` : ''}` : undefined}
    >
      <span
        className={`priority-badge priority-${priority.level}`}
      >
        <span className="priority-label">{style.label}</span>
        {showScore && (
          <span className="priority-score">{priority.score}</span>
        )}
      </span>
    </div>
  );
}

interface PriorityFilterProps {
  value: string;
  onChange: (value: string) => void;
}

export function PriorityFilter({ value, onChange }: PriorityFilterProps) {
  const options = [
    { key: 'all', label: '全部优先级' },
    { key: 'urgent', label: '紧急' },
    { key: 'high', label: '高' },
    { key: 'medium', label: '中' },
    { key: 'low', label: '低' },
  ];

  return (
    <div className="priority-filter">
      <select
        aria-label="任务优先级" className="priority-select"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((opt) => (
          <option key={opt.key} value={opt.key}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}

interface PrioritySortButtonProps {
  onSort: () => void;
  isActive: boolean;
}

export function PrioritySortButton({ onSort, isActive }: PrioritySortButtonProps) {
  return (
    <button
      className={`priority-sort-btn ${isActive ? 'active' : ''}`}
      aria-pressed={isActive}
      onClick={onSort}
      title="按智能优先级排序"
    >
      <ArrowUpDown size={14} aria-hidden /> 智能排序
    </button>
  );
}
