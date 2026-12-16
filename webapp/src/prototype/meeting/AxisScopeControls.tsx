import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMeetingScope } from './_scopeContext';
import { ScopePicker } from './ScopePicker';
import { WorkspaceAccessNotice } from '../../shared';

export function ScopePill() {
  const scope = useMeetingScope();
  const total = scope.kinds.reduce((n, g) => n + g.instances.length, 0);
  return <ScopePicker groups={scope.kinds} selectedId={scope.effectiveScopeId}
    meta={!scope.effectiveScopeId && !scope.failed && total ? total + ' 个分组' : undefined}
    unavailable={scope.unavailable} loading={scope.loading} failed={scope.failed}
    retry={scope.retry} onSelect={scope.setInstance} />;
}

// 今天的统计始终覆盖全库。用户明确选好分组后，进入该分组的会议列表。
export function LibraryScopeShortcut() {
  const scope = useMeetingScope();
  const navigate = useNavigate();
  return <ScopePicker groups={scope.kinds} selectedId="" heading="选择范围，打开会议库"
    loading={scope.loading} failed={scope.failed} retry={scope.retry} onOpen={scope.requestDirectory}
    onSelect={(scopeKind, scopeId) => navigate(scopeId
      ? '/meeting/library?' + new URLSearchParams({ scopeKind, scopeId }) : '/meeting/library')} />;
}

export function ScopeSelection() {
  const scope = useMeetingScope();
  const [searchParams] = useSearchParams();
  const requestedScopeId = searchParams.get('scopeId');
  if (scope.loading) return <p role="status" style={{ padding: 24 }}>正在读取会议范围…</p>;
  if (scope.unavailable && requestedScopeId) {
    return (
      <section style={{ margin: '24px auto', padding: '8px clamp(16px, 3vw, 32px)', maxWidth: 800 }}>
        <h2 style={{ fontSize: 20, fontWeight: 600 }}>范围不可用</h2>
        <WorkspaceAccessNotice
          kind="scope"
          resourceId={requestedScopeId}
          resourceLabel="分组范围"
          httpStatus={404}
          backTo="/meeting/library"
          backLabel="会议库"
          compact
        />
      </section>
    );
  }
  const hasScopes = scope.kinds.some(g => g.instances.length);
  return (
    <section style={{ margin: '24px auto', padding: '8px clamp(16px, 3vw, 32px)', maxWidth: 800 }}>
      <h2 style={{ fontSize: 20, fontWeight: 600 }}>{scope.unavailable ? '范围不可用' : '选择分析范围'}</h2>
      <p style={{ margin: '8px 0 20px', fontSize: 14, color: 'var(--ink-2)', lineHeight: 1.6 }}>
        {scope.unavailable ? '当前工作区找不到链接中的范围。请重新选择。'
          : hasScopes ? '从右上角切换项目、相关方或主题，查看关联会议的分析。'
          : scope.failed ? '暂时无法获取可选范围。' : '当前工作区还没有会议分组。'}
      </p>
      {hasScopes && !scope.unavailable && <div className="mn-quick-scopes">
        {scope.kinds.flatMap(g => g.instances.slice(0, 3).map(i => ({ ...i, group: g }))).slice(0, 3)
          .map(item => <button type="button" key={item.id} onClick={() => scope.setInstance(item.group.id, item.id)}>
            <small>{item.group.label}</small>{item.label}
          </button>)}
      </div>}
      {scope.failed && <button style={{ marginLeft: 8 }} onClick={scope.retry}>重新读取范围</button>}
      <div style={{ marginTop: 18, fontSize: 13 }}>
        <Link to="/meeting/library" style={{ color: 'var(--teal)' }}>前往会议库管理分组 →</Link>
      </div>
    </section>
  );
}
