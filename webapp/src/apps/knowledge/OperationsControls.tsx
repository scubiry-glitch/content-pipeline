import { useCallback, useState, type ComponentType } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useWorkspaceContext } from '../../shared';
import { knowledgeRequest } from './knowledgeApi';
import { useRead } from './useKnowledgeRead';
import './stories.css';

export type BoardContext = { workspaceId: string; scopeId?: string };
export function WorkspaceBoard({
  view: View,
  scoped = false,
}: {
  view: ComponentType<BoardContext>;
  scoped?: boolean;
}) {
  const { workspaceId, loading } = useWorkspaceContext();
  const [params] = useSearchParams();
  const scopeId = scoped ? params.get('scopeId') || undefined : undefined;
  return workspaceId ? (
    <View key={workspaceId + '/' + (scopeId ?? '')} workspaceId={workspaceId} scopeId={scopeId} />
  ) : (
    <p role="status">{loading ? '加载工作区…' : '请选择工作区'}</p>
  );
}
export function boardUrl(path: string, ctx: BoardContext, filters: Record<string, string | number> = {}) {
  const q = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) q.set('scopeId', ctx.scopeId);
  for (const [key, value] of Object.entries(filters)) if (value !== '') q.set(key, String(value));
  return '/knowledge/' + path + '?' + q;
}
export function useBoard<T>(url: string, revision = 0) {
  return useRead(
    useCallback((signal: AbortSignal) => knowledgeRequest<T>(url, 'GET', signal), [url, revision]),
  );
}
export function useChanges() {
  const [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  async function save(work: () => Promise<unknown>) {
    setBusy(true);
    setMessage('');
    try {
      await work();
      setRevision((v) => v + 1);
      setMessage('已保存');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  return { revision, busy, message, save, refresh: () => setRevision((v) => v + 1) };
}
export const pageSize = 25;
export function Pager({
  offset,
  more,
  onChange,
}: {
  offset: number;
  more: boolean;
  onChange: (n: number) => void;
}) {
  return (
    <nav aria-label="分页">
      <button disabled={!offset} onClick={() => onChange(Math.max(0, offset - pageSize))}>
        上一页
      </button>
      <span>第 {Math.floor(offset / pageSize) + 1} 页</span>
      <button disabled={!more} onClick={() => onChange(offset + pageSize)}>
        下一页
      </button>
    </nav>
  );
}
export const tierLabel = (tier: string | null) =>
  ({ high: '高', mid: '中', medium: '中', low: '低' })[tier ?? ''] ?? '未评级';
