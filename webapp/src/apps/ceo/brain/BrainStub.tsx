import { Link, useParams } from 'react-router-dom';
import { TasksRoom } from './TasksRoom';
import { WorkspaceLinks } from '../shared/WorkspaceLinks';
import { brainLinks } from './_brainConfigs';

export function BrainStub() {
  const { sub } = useParams<{ sub: string }>();
  if (sub === 'tasks') return <TasksRoom />;
  const links = sub && Object.hasOwn(brainLinks, sub) && brainLinks[sub];
  return links ? <WorkspaceLinks links={links} /> : (
    <p>找不到这个分类。<Link to="/ceo/internal/brain">返回外脑图书馆</Link></p>
  );
}

export default BrainStub;
