import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useWorkspaceContext } from '../../shared';
import { KbConceptMountsPanel, KbConfirmedRoutingRulesPanel, useConceptCatalog } from './KbConceptMountsSection';
import { knowledgeApi } from './knowledgeApi';
import { KnowledgeNavBar } from './KnowledgeNavBar';
import { type BoardContext } from './OperationsControls';
import { RoutesRegistryView, type RegistryEntryItem } from './KnowledgeOpsViews';

const pageStyle = { padding: '24px 16px', maxWidth: 1320, margin: '0 auto' } as const;

export function RoutesRegistryPage() {
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab');
  const activeTab: 'registry' | 'mounts' | 'rules' =
    rawTab === 'mounts' || rawTab === 'rules' ? rawTab : 'registry';
  const boardCtx: BoardContext = useMemo(() => ({ workspaceId }), [workspaceId]);

  const [kindFilter, setKindFilter] = useState<'' | 'axis' | 'topic' | 'entity'>('');
  const [q, setQ] = useState('');
  const [newKind, setNewKind] = useState<'topic' | 'entity' | 'axis'>('topic');
  const [newAxis, setNewAxis] = useState<'knowledge' | 'projects' | 'people'>('knowledge');
  const [newName, setNewName] = useState('');
  const [entries, setEntries] = useState<RegistryEntryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [catalogTick, setCatalogTick] = useState(0);

  const catalog = useConceptCatalog(boardCtx, catalogTick);

  const load = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    knowledgeApi
      .listRegistryEntries({ kind: kindFilter || undefined, q: q.trim() || undefined })
      .then((rows) => {
        if (!cancelled) setEntries(rows);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, kindFilter, q]);

  useEffect(() => load(), [load]);

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setFeedback(null);
    try {
      await knowledgeApi.createRegistryEntry({
        kind: newKind,
        name: trimmed,
        ...(newKind === 'axis' ? { axis: newAxis } : {}),
        state: 'confirmed',
      });
      setNewName('');
      setFeedback(`已写入内核注册表：${trimmed}`);
      load();
      setCatalogTick((v) => v + 1);
    } catch (e: any) {
      setFeedback(`写入失败：${e?.message ?? String(e)}`);
    }
  };

  const handleDecide = async (id: string, state: 'confirmed' | 'rejected') => {
    try {
      await knowledgeApi.decideRegistryEntry(id, state);
      setFeedback(state === 'confirmed' ? '候选已确认。' : '候选已驳回。');
      load();
      setCatalogTick((v) => v + 1);
    } catch (e: any) {
      setFeedback(`复核失败：${e?.message ?? String(e)}`);
    }
  };

  const handleAddAlias = async (id: string, alias: string) => {
    try {
      await knowledgeApi.addRegistryAlias(id, alias);
      setFeedback(`已追加别名「${alias}」。`);
      load();
    } catch (e: any) {
      setFeedback(`追加别名失败：${e?.message ?? String(e)}`);
    }
  };

  const switchTab = (tab: 'registry' | 'mounts' | 'rules') => {
    const next = new URLSearchParams(params);
    if (tab === 'registry') next.delete('tab');
    else next.set('tab', tab);
    setParams(next, { replace: false });
  };

  const tabBtn = (tab: 'registry' | 'mounts' | 'rules', label: string, first = false) => {
    const active = activeTab === tab;
    return (
      <button
        key={tab}
        type="button"
        onClick={() => switchTab(tab)}
        style={{
          padding: '8px 12px',
          minHeight: 42,
          border: 'none',
          borderLeft: first ? 'none' : '1px solid var(--kb-line, #d1d5db)',
          cursor: 'pointer',
          fontSize: 13,
          background: active ? 'var(--kb-accent, #2563eb)' : 'var(--kb-surface, #fff)',
          color: active ? 'var(--kb-on-accent, #fff)' : 'var(--kb-ink-2, #374151)',
          fontWeight: active ? 600 : 400,
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </button>
    );
  };

  const candidateCount = entries.filter((e) => e.state === 'candidate').length;
  const rulesCount = catalog.data?.rules.length ?? 0;

  return (
    <div style={pageStyle}>
      <KnowledgeNavBar />
      <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>概念与路由管理</h1>
      <p style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, margin: '0 0 14px' }}>
        审核新概念，维护别名和议题归属，查看已确认的路由规则。
      </p>

      <div style={{ marginBottom: 14 }}>
        <div style={{ display: 'inline-flex', border: '1px solid var(--kb-line, #d1d5db)', borderRadius: 6, overflow: 'hidden', flexWrap: 'wrap' }}>
          {tabBtn('registry', `概念审核${candidateCount ? `（${candidateCount}）` : ''}`, true)}
          {tabBtn('mounts', '主题挂载')}
          {tabBtn('rules', `路由规则${catalog.data ? `（${rulesCount}）` : ''}`)}
        </div>
      </div>

      {activeTab === 'registry' && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14, padding: 12, background: 'var(--kb-surface-2, #f9fafb)', borderRadius: 8, border: '1px solid var(--kb-line, #e5e7eb)' }}>
            <select value={newKind} onChange={(e) => setNewKind(e.target.value as any)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13 }}>
              <option value="topic">新增议题概念 (topic)</option>
              <option value="entity">新增主体 (entity)</option>
              <option value="axis">新增三轴节点 (axis)</option>
            </select>
            {newKind === 'axis' && (
              <select value={newAxis} onChange={(e) => setNewAxis(e.target.value as any)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13 }}>
                <option value="knowledge">知识轴</option>
                <option value="projects">项目轴</option>
                <option value="people">人物轴</option>
              </select>
            )}
            <input
              type="text"
              placeholder="输入规范名…"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 220, fontSize: 13 }}
            />
            <button type="button" onClick={handleCreate} style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: 'var(--kb-accent, #2563eb)', color: 'var(--kb-on-accent, #fff)', fontWeight: 600, cursor: 'pointer', fontSize: 13 }}>
              新增并确认
            </button>

            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select aria-label="按类型筛选" value={kindFilter} onChange={(e) => setKindFilter(e.target.value as any)} style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 13 }}>
                <option value="">全部类型</option>
                <option value="topic">议题</option>
                <option value="entity">主体</option>
                <option value="axis">三轴节点</option>
              </select>
              <input
                type="search"
                placeholder="搜索规范名…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--kb-line, #d1d5db)', width: 160, fontSize: 13 }}
              />
            </div>
          </div>

          {feedback && <div role="status" style={{ marginBottom: 10, padding: '8px 12px', borderRadius: 6, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)', fontSize: 13 }}>{feedback}</div>}
          {error && <div role="alert" style={{ color: 'var(--kb-rose, #b91c1c)', fontSize: 13, marginBottom: 10 }}>加载失败：{error}</div>}
          {loading && entries.length === 0 && <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>加载中…</div>}
          {!loading && !error && <RoutesRegistryView entries={entries} onDecide={handleDecide} onAddAlias={handleAddAlias} />}
        </>
      )}

      {activeTab === 'mounts' && (
        <KbConceptMountsPanel
          ctx={boardCtx}
          catalog={catalog.data}
          loading={catalog.loading}
          error={catalog.error}
          onMutated={() => {
            catalog.reload();
            load();
          }}
        />
      )}

      {activeTab === 'rules' && (
        <KbConfirmedRoutingRulesPanel
          rules={catalog.data?.rules ?? []}
          loading={catalog.loading}
          error={catalog.error}
        />
      )}
    </div>
  );
}
