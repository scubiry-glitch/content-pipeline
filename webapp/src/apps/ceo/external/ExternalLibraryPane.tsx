import { BookOpen, ListChecks, Folders, Users } from 'lucide-react';
import { WorkspaceLinks } from '../shared/WorkspaceLinks';

const links = [
  { title: '跨线跟进', description: '汇总各故事线的决议、承诺、风险和未归线事项。', icon: ListChecks, to: '/ceo/external/library/execution' },
  { title: '人物轴', description: '按人追踪承诺、履约情况和角色变化。', icon: Users, to: '/meeting/axes/people' },
  { title: '项目轴', description: '回溯项目决策，查看风险和未解决的问题。', icon: Folders, to: '/meeting/axes/projects' },
  { title: '知识轴', description: '对照会议证据，检验假设与共识。', icon: BookOpen, to: '/meeting/axes/knowledge' },
];

export function ExternalLibraryPane() {
  return <main className="ceo-directory">
    <h1>执行账本</h1>
    <WorkspaceLinks links={links} />
  </main>;
}

export default ExternalLibraryPane;
