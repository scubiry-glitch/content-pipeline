import { CalendarDays, Files, FilePlus2 } from 'lucide-react';
import { WorkspaceLinks } from '../shared/WorkspaceLinks';

const links = [
  { title: '今日', description: '查看近期会议和需要跟进的事项。', icon: CalendarDays, to: '/meeting/today' },
  { title: '会议纪要', description: '按项目、客户或主题查找会议记录。', icon: Files, to: '/meeting/library' },
  { title: '新建会议', description: '添加一场会议，整理录音或文字记录。', icon: FilePlus2, to: '/meeting/new' },
];

export function ExternalMeetingsPane() {
  return <main className="ceo-directory">
    <h1>会议</h1>
    <WorkspaceLinks links={links} />
  </main>;
}

export default ExternalMeetingsPane;
