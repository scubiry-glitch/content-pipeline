import { useMeetingScope } from '../../../prototype/meeting/_scopeContext';
import { TopicBriefsView } from './TopicBriefsView';

/** 阅读议题不加载或写入专家配置。 */
export function ScopeTopicsPage() {
  const scope = useMeetingScope();
  const groups = scope.kinds.filter(g => g.instances.length);
  const value = scope.effectiveScopeId;
  return <section style={{ maxWidth: 1040, margin: '0 auto', padding: 'clamp(16px, 3vw, 36px)' }}>
    <h1 style={{ font: '600 26px var(--serif)', margin: '0 0 16px' }}>跨会议题</h1>
    <label style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 22, fontSize: 14 }}>
      范围
      <select value={value || ''} disabled={scope.loading} style={{ width: 'min(80%, 400px)', minHeight: 42, border: '1px solid var(--line)', background: 'var(--paper)', borderRadius: 8, padding: '6px 10px' }}
        onChange={e => {
          const id = e.target.value;
          const group = groups.find(g => g.instances.some(i => i.id === id));
          if (group) scope.setInstance(group.id, id);
        }}>
        <option value="" disabled>选择项目、相关方或主题</option>
        {groups.map(g => <optgroup label={g.label} key={g.id}>
          {g.instances.map(i => <option key={i.id} value={i.id}>{i.label}</option>)}
        </optgroup>)}
      </select>
    </label>
    {scope.loading ? <p role="status">正在读取范围…</p> :
      scope.failed ? <p role="alert">范围读取不完整。<button onClick={scope.retry}>重试</button></p> :
      scope.unavailable ? <p role="alert">此范围不属于当前工作区或已不可用，请重新选择。</p> :
      value ? <TopicBriefsView key={value} targetKind="scope" targetId={value}/> :
      <p>{groups.length ? '选择一个范围，查看议题在不同会议中的演进。' : '还没有可用分组，请先在会议库中整理会议。'}</p>}
  </section>;
}
