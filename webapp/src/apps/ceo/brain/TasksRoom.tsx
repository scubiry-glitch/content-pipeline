import { useEffect, useState } from 'react';
import './tasksRoom.css';
import { fetchBrainTasks, fetchBrainOverview, type BrainTask, type BrainOverview } from './_brainApi';

const modules: Record<string, string> = { mn: '会议', ceo: '驾驶舱' };
const states: Record<string, string> = {
  queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已取消',
};
const axes: Record<string, string> = {
  people: '人物轴', projects: '项目轴', knowledge: '知识轴',
  compass: '方向', boardroom: '董事会', tower: '协调', 'war-room': '团队', situation: '各方', balcony: '个人',
};

export function TasksRoom() {
  const [tasks, setTasks] = useState<BrainTask[] | null>();
  const [overview, setOverview] = useState<BrainOverview | null>();
  const [moduleFilter, setModuleFilter] = useState<string>('all');

  useEffect(() => {
    let cancelled = false;
    setTasks(undefined);
    const load = async () => {
      const [t, o] = await Promise.all([
        fetchBrainTasks({ module: moduleFilter === 'all' ? undefined : moduleFilter, limit: 30 }),
        fetchBrainOverview(),
      ]);
      if (!cancelled) {
        setTasks(t);
        setOverview(o);
      }
    };
    load();
    const id = setInterval(load, 8000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [moduleFilter]);

  return <section className="ceo-tasks" aria-label="任务队列">
    {overview === null && <p role="alert">暂时无法读取任务统计。</p>}
    {overview && <div className="ceo-tasks-overview">
      {Object.entries(overview.byModule).map(([module, stats]) => (
        <div key={module}>
          <strong>{modules[module] ?? module}</strong>
          <span>排队 {stats.queued}</span><span>运行 {stats.running}</span>
          <span>完成 {stats.succeeded}</span><span>失败 {stats.failed}</span>
        </div>
      ))}
      <div>近 7 天模型调用 <strong>{overview.recentLlmCalls} 次</strong></div>
    </div>}
    <div className="ceo-tasks-filters" role="group" aria-label="按模块筛选">
      {Object.entries({ all: '全部', ...modules }).map(([id, label]) => (
        <button key={id} type="button" aria-pressed={moduleFilter === id} onClick={() => setModuleFilter(id)}>
          {label}
        </button>
      ))}
    </div>
    {tasks === undefined && <p role="status">正在读取任务…</p>}
    {tasks === null && <p role="alert">暂时无法读取任务，稍后会自动重试。</p>}
    {tasks?.length === 0 && <p role="status">当前没有任务。会议或驾驶舱开始分析后，可在这里查看进度。</p>}
    {!!tasks?.length && <ul>
      {tasks.map(task => (
        <li key={task.id}>
          <span>{modules[task.module] ?? task.module}</span>
          <strong>{axes[task.axis] ?? task.axis}</strong>
          <small>{[task.scope_kind, task.scope_id?.slice(0, 8), task.preset].filter(Boolean).join(' · ')}</small>
          <span data-state={task.state}>
            {task.progress_pct != null && task.state === 'running' &&
              <progress aria-label="任务进度" max={100} value={task.progress_pct} />}
            {states[task.state] ?? task.state}
          </span>
        </li>
      ))}
    </ul>}
  </section>;
}

export default TasksRoom;
