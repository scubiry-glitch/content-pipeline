import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useWorkspaceContext, ViewMetaBar } from '../../shared';
import { graphApi, growthNames, type Graph, type GraphContext, type GraphEdit, type Growth } from './graphApi';
import { GraphTree } from './GraphTree';
import { Pending, useRead } from './useKnowledgeRead';
import './graph.css';

function Editor({
  ctx,
  target,
  graph,
  saved,
  close,
}: {
  ctx: GraphContext;
  target: GraphEdit;
  graph: Graph;
  saved: () => void;
  close: () => void;
}) {
  const rename = target.kind === 'name';
  const [value, setValue] = useState(rename ? target.label : '');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const label = rename ? '主体新名称' : target.kind === 'domain' ? '目标领域' : '目标主体';
  const choices = target.kind === 'domain' ? graph.editing.domains : graph.editing.subjects;
  async function submit() {
    if (busy || !value.trim()) return;
    setBusy(true);
    setError('');
    try {
      await graphApi.edit(ctx, target, value.trim());
      saved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  return (
    <section aria-label="人工调整" className="graph-editor">
      <h2>
        {rename ? '主体改名' : target.kind === 'domain' ? '调整主体领域' : '移动故事线'} · {target.label}
      </h2>
      <p>
        {target.kind === 'subject'
          ? '所选主体将成为当前范围内这条线的人工归属。'
          : '此调整适用于当前工作区的所有范围。'}
      </p>
      <label>
        {label}{' '}
        {rename ? (
          <input
            autoFocus
            aria-label={label}
            maxLength={250}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        ) : (
          <select autoFocus aria-label={label} value={value} onChange={(e) => setValue(e.target.value)}>
            <option value="">请选择</option>
            {choices.map((c) => (
              <option value={c.id} key={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </label>
      <button type="button" aria-label="保存调整" disabled={busy || !value.trim()} onClick={submit}>
        {busy ? '保存中…' : '保存调整'}
      </button>
      <button type="button" disabled={busy} onClick={close}>
        取消
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
function GraphWorkspace({ ctx }: { ctx: GraphContext }) {
  const [revision, setRevision] = useState(0),
    [filter, setFilter] = useState<Growth | ''>('');
  const [target, setTarget] = useState<GraphEdit | null>(null);
  const read = useCallback((signal: AbortSignal) => graphApi.read(ctx, signal), [ctx, revision]);
  const result = useRead(read);
  if (!result?.data) return <Pending error={result?.error} />;
  const { data, meta } = result.data;
  return (
    <>
      <ViewMetaBar meta={meta} compact />
      <div className="graph-summary">
        <label>
          生长诊断{' '}
          <select
            aria-label="生长诊断"
            value={filter}
            onChange={(e) => setFilter(e.target.value as Growth | '')}
          >
            <option value="">全部（{data.lines.length}）</option>
            {Object.entries(growthNames).map(([id, name]) => (
              <option key={id} value={id}>
                {name}（{data.diagnostics[id as Growth] ?? 0}）
              </option>
            ))}
          </select>
        </label>
        <span>{data.reviewCount} 个来源待核对</span>
      </div>
      {target && (
        <Editor
          key={JSON.stringify(target)}
          ctx={ctx}
          target={target}
          graph={data}
          close={() => setTarget(null)}
          saved={() => {
            setTarget(null);
            setRevision((r) => r + 1);
          }}
        />
      )}
      <fieldset className="graph-branches" disabled={!!target} aria-label="图谱分支">
        <GraphTree graph={data} ctx={ctx} filter={filter} edit={setTarget} />
      </fieldset>
    </>
  );
}
export function GraphPage() {
  const { workspaceId, loading } = useWorkspaceContext(),
    [params] = useSearchParams();
  const scopeId = params.get('scopeId') || undefined;
  const ctx = useMemo(() => (workspaceId ? { workspaceId, scopeId } : null), [workspaceId, scopeId]);
  return (
    <div className="knowledge-graph">
      <h1>知识图谱树</h1>
      {loading ? (
        <Pending />
      ) : ctx ? (
        <GraphWorkspace key={JSON.stringify(ctx)} ctx={ctx} />
      ) : (
        <p role="status">请选择工作区。</p>
      )}
    </div>
  );
}
