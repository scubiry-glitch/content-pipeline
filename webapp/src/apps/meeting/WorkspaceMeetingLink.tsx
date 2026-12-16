import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { WorkspaceAccessNotice } from '../../shared';

export function WorkspaceMeetingLink() {
  const { id } = useParams<{ id: string }>();
  const [query] = useSearchParams();
  const targets = query.getAll('workspaceId');
  const target = targets.length === 1 ? targets[0] : '';
  return <OpenMeeting key={id + '/' + target} id={id} target={target} />;
}

function OpenMeeting({ id, target }: { id?: string; target: string }) {
  const navigate = useNavigate();
  const { loading, currentWorkspace, workspaces, switchWorkspace } = useAuth();
  const pending = useRef<Promise<void> | null>(null);
  const [finished, setFinished] = useState(false);
  const member = Boolean(id && target && workspaces.some(w => w.id === target));
  const ready = currentWorkspace?.id === target;

  useEffect(() => {
    if (loading || !member || ready || finished) return;
    pending.current ??= switchWorkspace(target);
    let active = true;
    const done = () => { if (active) setFinished(true); };
    void pending.current.then(done, done);
    return () => { active = false; };
  }, [loading, member, ready, finished, switchWorkspace, target]);

  if (!loading && !member) {
    return (
      <main style={{ padding: 16 }}>
        <WorkspaceAccessNotice
          kind="meeting"
          resourceId={id}
          resourceLabel="会议"
          httpStatus={403}
          backTo="/meeting/library"
          backLabel="会议库"
          onSwitched={() => {
            if (id) navigate('/meeting/' + encodeURIComponent(id) + '/a', { replace: true });
          }}
        />
      </main>
    );
  }
  // 切换后的会话刷新也可能失败，必须确认当前工作区已变化。
  if (!loading && ready && id) return <Navigate to={'/meeting/' + encodeURIComponent(id) + '/a'} replace />;
  if (finished) return <main role="alert" style={{ padding: 32 }}>无法切换到会议所属工作区，请稍后重试。</main>;
  return <main style={{ padding: 32 }} role="status">正在打开会议详情…</main>;
}
