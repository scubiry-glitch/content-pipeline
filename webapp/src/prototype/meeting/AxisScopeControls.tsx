import { Link } from 'react-router-dom';
import { useMeetingScope } from './_scopeContext';

export function ScopePill() {
  const scope = useMeetingScope();
  return (
    <select aria-label="会议范围" value={scope.unavailable ? 'unavailable' : scope.effectiveScopeId}
      disabled={scope.loading}
      title={scope.label}
      onChange={event => {
        const id = event.target.value;
        if (!id) return scope.setKind('all');
        const group = scope.kinds.find(g => g.instances.some(i => i.id === id));
        if (group) scope.setInstance(group.id, id);
      }}
      style={{ maxWidth: 'min(240px, 43vw)', padding: '7px 10px', borderRadius: 7, fontSize: 13,
        color: 'var(--ink)', background: 'var(--paper)', border: '1px solid var(--line)', cursor: 'pointer' }}>
      {scope.unavailable && <option value="unavailable" disabled>范围不可用</option>}
      <option value="">{scope.loading ? '正在读取范围…' : '全库'}</option>
      {scope.kinds.filter(group => group.instances.length > 0).map(group =>
        <optgroup key={group.id} label={group.label}>
          {group.instances.map(item =>
            <option key={item.id} value={item.id}>{item.label}{item.meta && ' · ' + item.meta}</option>)}
        </optgroup>)}
    </select>
  );
}

export function ScopeSelection() {
  const scope = useMeetingScope();
  if (scope.loading) return <p role="status" style={{ padding: 24 }}>正在读取会议范围…</p>;
  const hasScopes = scope.kinds.some(g => g.instances.length);
  return (
    <section style={{ margin: '24px auto', padding: '8px clamp(16px, 3vw, 32px)', maxWidth: 800 }}>
      <h2 style={{ fontSize: 20, fontWeight: 600 }}>{scope.unavailable ? '范围不可用' : '选择分析范围'}</h2>
      <p style={{ margin: '8px 0 20px', fontSize: 14, color: 'var(--ink-2)', lineHeight: 1.6 }}>
        {scope.unavailable ? '当前工作区找不到链接中的范围。请重新选择。'
          : hasScopes ? '选择一个项目、相关方或主题，查看相关会议的分析。'
          : scope.failed ? '暂时无法获取可选范围。' : '当前工作区还没有会议分组。'}
      </p>
      {hasScopes && <ScopePill />}
      {scope.failed && <button style={{ marginLeft: 8 }} onClick={scope.retry}>重新读取范围</button>}
      <div style={{ marginTop: 18, fontSize: 13 }}>
        <Link to="/meeting/library" style={{ color: 'var(--teal)' }}>前往会议库管理分组 →</Link>
      </div>
    </section>
  );
}
