import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import type { Notification } from '../contexts/NotificationContext';

const icons = { error: CircleAlert, success: CircleCheck, warning: TriangleAlert, info: Info };
const labels = { error: '错误', success: '成功', warning: '提醒', info: '消息' };

export function NotificationIcon({ type }: Pick<Notification, 'type'>) {
  const Icon = icons[type] ?? Info;
  return <Icon size={18} aria-label={labels[type]} />;
}
