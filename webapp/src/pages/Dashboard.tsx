import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Plus, RefreshCw } from 'lucide-react';
import { useTasks } from '../contexts/TasksContext';
import { STATUS_MAP, STAGES } from '../types';
import { StageConfig } from '../components/StageConfig';
import { SidebarStats } from '../components/SidebarStats';
import { DashboardCharts } from '../components/DashboardCharts';
import { DailyReport } from '../components/DailyReport';
import { ExpertInsights } from '../components/ExpertInsights';
import './Dashboard.css';

export function Dashboard() {
  const { tasks: allTasks, loading, fetchTasks, isOffline, error } = useTasks();
  const [selectedStage, setSelectedStage] = useState<number | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const tasks = allTasks.filter(t => !t.is_hidden);
  const pending = tasks.filter(t => t.status === 'pending');
  const completed = tasks.filter(t => t.status === 'completed');
  const active = tasks.filter(t => (STATUS_MAP[t.status]?.stage ?? 0) > 0 && t.status !== 'completed');
  const failed = tasks.filter(t => t.status === 'failed');
  const overdue = tasks.filter(t => t.status !== 'completed' && t.due_date && Date.parse(t.due_date) < Date.now());
  const review = tasks.filter(t => t.status === 'reviewing' && t.quality_score != null && t.quality_score < 60);
  const counts = [
    ['总任务', tasks.length], ['待处理', pending.length], ['进行中', active.length], ['已完成', completed.length],
    ...(failed.length ? [['失败', failed.length]] : []),
  ];
  const alerts = [
    overdue.length > 0 && `${overdue.length} 个任务已逾期`,
    pending.length > 5 && `${pending.length} 个任务等待分配`,
    review.length > 0 && `${review.length} 个任务的评审分数低于 60 分`,
  ].filter(Boolean);

  useEffect(() => {
    if (!loading && !error && !isOffline) setLastRefresh(new Date());
  }, [allTasks, loading, error, isOffline]);

  const refresh = async () => {
    setIsRefreshing(true);
    try { await fetchTasks(); } finally { setIsRefreshing(false); }
  };

  return (
    <section className="production-overview" aria-labelledby="overview-title">
      <header className="overview-heading">
        <h1 id="overview-title">任务概览</h1>
        <div className="overview-actions">
          <span role="status">{isOffline ? '离线 · 显示缓存' : error || (loading || isRefreshing ? '更新中…'
            : lastRefresh && '更新于 ' + lastRefresh.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }))}</span>
          <button disabled={isRefreshing || loading} onClick={refresh} aria-label="刷新任务" title="刷新任务">
            <RefreshCw size={15} />
          </button>
          <DailyReport completed={completed} active={active} pending={pending} />
          <Link className="overview-new" to="/tasks" state={{ createTask: true }}><Plus size={16} />新建任务</Link>
        </div>
      </header>
      <dl className="overview-counts">
        {counts.map(([name, count]) => (
          <div key={name}><dt>{name}</dt><dd>{loading && !tasks.length ? '—' : count}</dd></div>
        ))}
      </dl>
      {alerts.length > 0 && (
        <div className="overview-alert">
          <span>{alerts.join(' · ')}</span><Link to="/tasks">查看任务</Link>
        </div>
      )}
      <div className="overview-columns">
        <div className="overview-panel">
          <div className="overview-row"><h2>最近任务</h2><Link to="/tasks">全部任务</Link></div>
          {tasks.length === 0 && <p>{error || (loading ? '正在加载任务…' : '暂无任务，点击「新建任务」开始。')}</p>}
          {tasks.slice(0, 5).map(task => (
            <Link key={task.id} className="overview-task" to={'/tasks/' + task.id}>
              <span>{task.topic?.split('\n')[0] || '未命名任务'}</span>
              <span>{STATUS_MAP[task.status]?.text ?? task.status}</span>
            </Link>
          ))}
        </div>
        <DashboardCharts tasks={tasks} />
      </div>
      <section className="overview-panel">
        <div className="overview-row"><h2>生产阶段</h2><Link to="/tasks">开始写作</Link></div>
        <div className="overview-stages">
          {Object.values(STAGES).map(stage => (
            <button key={stage.id} onClick={() => setSelectedStage(stage.id)} title={'配置' + stage.name}>
              <span>{stage.name}</span>
              <b>{active.filter(t => STATUS_MAP[t.status]?.stage === stage.id).length}</b>
            </button>
          ))}
        </div>
      </section>
      <div className="overview-columns">
        <ExpertInsights />
        <SidebarStats />
      </div>
      <StageConfig stage={selectedStage} isOpen={selectedStage !== null} onClose={() => setSelectedStage(null)} />
    </section>
  );
}
