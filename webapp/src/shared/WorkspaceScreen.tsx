import { Suspense, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { ContentSkeleton, type LoadingVariant } from './LoadingFrame';

export function PageLoading({
  variant = 'page',
  label = '正在加载页面…',
}: {
  variant?: LoadingVariant;
  label?: string;
} = {}) {
  return <ContentSkeleton variant={variant} label={label} showBar />;
}

// 切换工作区时卸载旧壳并清空页内状态；仅详情壳（resetOnId=true）在切换 :id 时整体重置。
export function WorkspaceScreen({
  children,
  resetOnId = false,
}: {
  children: ReactNode;
  resetOnId?: boolean;
}) {
  const { currentWorkspace } = useAuth();
  const { id } = useParams();
  const screenKey = resetOnId
    ? `${currentWorkspace?.id ?? ''}/${id ?? ''}`
    : (currentWorkspace?.id ?? '');
  return (
    <Suspense key={screenKey} fallback={<PageLoading />}>
      {children}
    </Suspense>
  );
}
