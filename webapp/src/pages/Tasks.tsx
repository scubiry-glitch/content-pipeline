import { useState, useEffect } from 'react';
import { useLocation, NavLink } from 'react-router-dom';
import { TaskList } from '../components/TaskList';
import { CreateTaskModal, type CreateTaskData } from '../components/CreateTaskModal';
import { Plus } from 'lucide-react';
import { TASK_STATUS_FILTERS, useSettings } from '../contexts/SettingsContext';
import { useTasks } from '../contexts/TasksContext';
import './Tasks.css';

const TABS = [
  { label: '任务列表', path: '/tasks' },
  { label: '隐藏任务', path: '/archive/hidden' },
  { label: '回收站', path: '/archive/recycle-bin' },
  { label: '编排器', path: '/orchestrator' },
];

export function Tasks() {
  const { settings } = useSettings();
  const [activeFilter, setActiveFilter] = useState<string>(settings.defaultFilter);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const { tasks, createTask } = useTasks();
  const location = useLocation();

  // 计算各状态任务数量
  const visibleTasks = tasks.filter(task => !task.is_hidden);
  const statusCounts = visibleTasks.reduce((acc, task) => {
    acc[task.status] = (acc[task.status] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  // 处理从其他页面导航过来的创建任务请求
  useEffect(() => {
    const state = location.state as { createTask?: boolean; topic?: string };
    if (state?.createTask) {
      setShowCreateModal(true);
      window.history.replaceState({}, document.title);
    }
  }, [location]);

  const handleCreateTask = async (data: CreateTaskData) => {
    if (isCreating) return; // 防止重复提交
    
    setIsCreating(true);
    try {
      const formats = Object.entries(data.outputFormats)
        .filter(([, checked]) => checked)
        .map(([key]) => key);

      let enrichedTopic = data.topic;
      if (data.context) {
        enrichedTopic += `\n\n[背景资料]\n${data.context}`;
      }
      if (data.sourceMaterials && data.sourceMaterials.length > 0) {
        enrichedTopic += `\n\n[参考素材]\n`;
        data.sourceMaterials.forEach((material, index) => {
          enrichedTopic += `${index + 1}. ${material.title}\n`;
        });
      }

      await createTask(enrichedTopic, formats);
      setShowCreateModal(false);
    } catch (err) {
      console.error('Failed to create task:', err);
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <section className="tasks-layout" aria-labelledby="tasks-title">
      <header className="work-heading">
        <h1 id="tasks-title">任务中心</h1>
        <button type="button" className="work-new" onClick={() => setShowCreateModal(true)}>
          <Plus size={16} aria-hidden />新建任务
        </button>
      </header>
      <nav className="work-links" aria-label="任务导航">
        {TABS.map(tab => <NavLink key={tab.path} to={tab.path}>{tab.label}</NavLink>)}
      </nav>
      <div className="work-filters" role="group" aria-label="任务状态">
        {TASK_STATUS_FILTERS.map(({ key, label }) => {
          const count = key === 'all' ? visibleTasks.length : statusCounts[key] || 0;
          return (
            <button key={key} type="button" aria-label={label + ' ' + count}
              aria-pressed={activeFilter === key} onClick={() => setActiveFilter(key)}>
              {label}<span>{count}</span>
            </button>
          );
        })}
      </div>
      <TaskList filter={activeFilter} />

      {/* 创建任务弹窗 */}
      <CreateTaskModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onCreate={handleCreateTask}
        isCreating={isCreating}
      />
    </section>
  );
}
