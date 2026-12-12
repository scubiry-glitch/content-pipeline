import { useMeetingScope } from '../../../prototype/meeting/_scopeContext';
import { TopicBriefsView } from './TopicBriefsView';

/** 阅读议题不加载或写入专家配置。 */
export function ScopeTopicsPage() {
  const scope = useMeetingScope();
  const groups = scope.kinds.filter(g => g.instances.length);
  const value = scope.effectiveScopeId;
  return <section style={{ maxWidth: 1040, margin: '0 auto', padding: 'clamp(16px, 3vw, 36px)' }}>
    <h1 style={{ font: '600 26px var(--serif)', margin: '0 0 16px' }}>跨会议题</h1>
    {scope.loading ? <p role="status">正在读取范围…</p> :
      scope.failed ? <p role="alert">范围读取不完整。<button onClick={scope.retry}>重试</button></p> :
      scope.unavailable ? <p role="alert">此范围不属于当前工作区或已不可用，请重新选择。</p> :
      value ? <TopicBriefsView key={value} targetKind="scope" targetId={value}/> :
      <p>{groups.length ? '从右上角选择项目、相关方或主题，查看议题在不同会议中的演进。' : '还没有可用分组，请先在会议库中整理会议。'}</p>}
  </section>;
}
