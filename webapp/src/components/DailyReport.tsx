import { useState } from 'react';
import { Copy } from 'lucide-react';
import { STATUS_MAP, type Task } from '../types';

type ReportProps = { completed: Task[]; active: Task[]; pending: Task[] };

export function DailyReport({ completed, active, pending }: ReportProps) {
  const [message, setMessage] = useState('');
  const copyReport = async () => {
    const today = new Date();
    const finished = completed.filter(t => t.completed_at && new Date(t.completed_at).toDateString() === today.toDateString());
    const lines = (tasks: Task[]) => tasks.map(t => '- ' + t.topic.split('\n')[0] + '（' + STATUS_MAP[t.status].text + '）').join('\n') || '- 暂无';
    const report = [
      '# 工作日报 ' + today.toLocaleDateString('zh-CN'),
      '## 今日完成\n' + lines(finished),
      '## 进行中\n' + lines(active),
      '## 待处理\n' + lines(pending),
    ].join('\n\n');
    try {
      await navigator.clipboard.writeText(report);
      setMessage('日报已复制');
    } catch {
      setMessage('复制失败，请检查剪贴板权限');
    }
  };
  return (
    <>
      {message && <span role="status">{message}</span>}
      <button onClick={copyReport}><Copy size={15} />复制日报</button>
    </>
  );
}
