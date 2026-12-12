import { Suspense, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

export function PageLoading() {
  return <div role="status" style={{ padding: 24, fontSize: 14 }}>正在加载页面…</div>;
}

// 切换工作区和单场会议时卸载旧页面，避免沿用旧列表、选中项和异步结果。
export function WorkspaceScreen({ children }: { children: ReactNode }) {
  const { currentWorkspace } = useAuth();
  const { id } = useParams();
  return <Suspense key={currentWorkspace?.id + '/' + (id ?? '')} fallback={<PageLoading />}>{children}</Suspense>;
}
