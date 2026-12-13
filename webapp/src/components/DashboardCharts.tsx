import type { Task } from '../types';
import './DashboardCharts.css';

export function DashboardCharts({ tasks }: { tasks: Task[] }) {
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index);
    const onDate = (stamp?: string) => stamp && new Date(stamp).toDateString() === date.toDateString();
    return {
      label: index === 6 ? '今天' : (date.getMonth() + 1) + '/' + date.getDate(),
      created: tasks.filter(task => onDate(task.created_at)).length,
      completed: tasks.filter(task => task.status === 'completed' && onDate(task.completed_at)).length,
    };
  });
  const max = Math.max(1, ...days.flatMap(day => [day.created, day.completed]));
  const durations = tasks.filter(t => t.status === 'completed' && t.completed_at)
    .map(t => Date.parse(t.completed_at!) - Date.parse(t.created_at)).filter(n => n >= 0);
  const meanHours = durations.reduce((sum, n) => sum + n, 0) / durations.length / 3600000;
  return (
    <section className="overview-panel">
      <div className="overview-row">
        <h2>近七天趋势</h2>
        <div className="overview-legend"><span>新增</span><span>完成</span></div>
      </div>
      <div className="overview-chart">
        {days.map(day => {
          const title = day.label + '新增 ' + day.created + '，完成 ' + day.completed;
          return (
            <div key={day.label} role="img" aria-label={title} title={title}>
              <div>
                <i style={{ height: (day.created / max * 100) + '%' }}><b>{day.created || ''}</b></i>
                <i style={{ height: (day.completed / max * 100) + '%' }}><b>{day.completed || ''}</b></i>
              </div>
              {day.label}
            </div>
          );
        })}
      </div>
      <div className="overview-row overview-period">
        <span>七天新增 {days.reduce((n, d) => n + d.created, 0)} 个</span>
        <span>平均完成耗时 {durations.length ? meanHours.toFixed(1) + ' 小时' : '—'}</span>
      </div>
    </section>
  );
}
