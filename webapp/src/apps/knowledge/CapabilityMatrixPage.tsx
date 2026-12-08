// webapp/src/apps/knowledge/CapabilityMatrixPage.tsx
// App 2 · 能力 × 项目透视矩阵（ADR-006 P4.5）
// - URL ?project=<projectKey>&capability=<id> 定位并高亮（App 1 → App 2 深链落点）
// - 列头链回 App 1 项目轴；单元格下钻列出文档，会议链回 App 1 会议详情（App 2 → App 1）

import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { meetingDetailLink, projectAxisLink, useWorkspaceContext } from '../../shared';
import { knowledgeApi, type CapabilityMatrix, type CellDocument, type MatrixProject, type MatrixRow } from './knowledgeApi';

const s = {
  page: { padding: '24px 16px', maxWidth: 1280, margin: '0 auto' } as const,
  muted: { color: '#6b7280', fontSize: 13 } as const,
  table: { borderCollapse: 'separate' as const, borderSpacing: 0, fontSize: 13, minWidth: '100%' },
  th: { position: 'sticky' as const, top: 0, background: '#f9fafb', borderBottom: '1px solid #e5e7eb', padding: '8px 10px', textAlign: 'left' as const, whiteSpace: 'nowrap' as const },
  rowHead: { position: 'sticky' as const, left: 0, background: '#fff', borderBottom: '1px solid #f3f4f6', padding: '8px 10px', whiteSpace: 'nowrap' as const },
  cell: { borderBottom: '1px solid #f3f4f6', padding: 4, textAlign: 'center' as const },
};

function cellColor(count: number, max: number): string {
  if (count === 0) return 'transparent';
  const t = Math.min(1, count / Math.max(1, max));
  return `rgba(37, 99, 235, ${0.12 + 0.55 * t})`;
}

export function CapabilityMatrixPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { workspaceId } = useWorkspaceContext();
  const [params, setParams] = useSearchParams();
  const focusProject = params.get('project');
  const focusCapability = params.get('capability');
  const [data, setData] = useState<CapabilityMatrix | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cellDocs, setCellDocs] = useState<CellDocument[] | null>(null);
  const [cellError, setCellError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null); setError(null);
    knowledgeApi.getCapabilityMatrix()
      .then((m) => { if (!cancelled) setData(m); })
      .catch((e) => { if (!cancelled) setError(String(e?.message ?? e)); });
    return () => { cancelled = true; };
  }, [workspaceId]);

  useEffect(() => {
    if (!focusProject || !focusCapability) { setCellDocs(null); return; }
    let cancelled = false;
    setCellDocs(null); setCellError(null);
    knowledgeApi.getCell(focusCapability, focusProject)
      .then((c) => { if (!cancelled) setCellDocs(c.documents); })
      .catch((e) => { if (!cancelled) setCellError(String(e?.message ?? e)); });
    return () => { cancelled = true; };
  }, [focusProject, focusCapability]);

  const max = useMemo(() => Math.max(0, ...(data?.rows ?? []).flatMap((r) => r.cells.map((c) => c.documentCount))), [data]);
  const focus = (next: { project?: string | null; capability?: string | null }) => {
    const n = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) v ? n.set(k, v) : n.delete(k);
    setParams(n, { replace: false });
  };

  const focusedProject = data?.projects.find((p) => p.key === focusProject) ?? null;
  const focusedRow = data?.rows.find((r) => r.capabilityId === focusCapability) ?? null;

  return (
    <div style={embedded ? undefined : s.page}>
      {!embedded && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
          <div>
            <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>能力 × 项目矩阵</h1>
            <p style={{ ...s.muted, margin: 0 }}>
              行是领域下的能力，列是项目（会议项目 + 文档标注的项目）。空格表示这个项目还没有该能力的材料。
            </p>
          </div>
          <Link
            to="/knowledge/pivot"
            style={{
              fontSize: 13,
              padding: '6px 12px',
              borderRadius: 999,
              border: '1px solid #d1d5db',
              color: '#1d4ed8',
              textDecoration: 'none',
              background: '#eff6ff',
              whiteSpace: 'nowrap',
            }}
          >
            打开 17 维自由透视矩阵 →
          </Link>
        </div>
      )}

      {error && <div role="alert" style={{ color: '#b91c1c' }}>加载失败：{error}</div>}
      {!error && !data && <div style={s.muted}>加载中…</div>}
      {data && (data.rows.length === 0 || data.projects.length === 0) && (
        <div style={{ ...s.muted, border: '1px dashed #d1d5db', borderRadius: 8, padding: 16 }}>
          {data.rows.length === 0 ? '还没有能力节点：先在领域骨架里建 domain › capability。' : '还没有项目：会议项目或文档 program 标注都会成为列。'}
        </div>
      )}

      {data && data.rows.length > 0 && data.projects.length > 0 && (
        <>
          <div style={{ ...s.muted, marginBottom: 8 }}>
            {data.rows.length} 个能力 · {data.projects.length} 个项目 · 空洞 {data.holes} 格
            {data.untaggedDocuments > 0 && ` · ${data.untaggedDocuments} 份项目文档未标注能力`}
          </div>
          <div style={{ overflow: 'auto', maxHeight: '65vh', border: '1px solid #e5e7eb', borderRadius: 8 }}>
            <table style={s.table}>
              <thead>
                <tr>
                  <th style={{ ...s.th, left: 0, zIndex: 2 }}>能力</th>
                  {data.projects.map((p) => (
                    <th key={p.key} style={{ ...s.th, background: p.key === focusProject ? '#dbeafe' : s.th.background }}>
                      <ProjectHeader project={p} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <MatrixRowView key={r.capabilityId} row={r} projects={data.projects} max={max}
                    focusProject={focusProject} focusCapability={focusCapability}
                    onPick={(project) => focus({ project, capability: r.capabilityId })} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {focusedProject && focusedRow && (
        <section aria-label="单元格文档" style={{ marginTop: 16, border: '1px solid #e5e7eb', borderRadius: 8, padding: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <h2 style={{ fontSize: 16, margin: 0 }}>{focusedRow.capabilityName} × {focusedProject.label}</h2>
            <button type="button" onClick={() => focus({ capability: null })} style={{ fontSize: 13 }}>关闭</button>
          </div>
          {cellError && <div role="alert" style={{ color: '#b91c1c' }}>{cellError}</div>}
          {!cellError && !cellDocs && <div style={s.muted}>加载中…</div>}
          {cellDocs && cellDocs.length === 0 && <div style={s.muted}>空洞：这个项目还没有该能力的材料。</div>}
          {cellDocs && cellDocs.length > 0 && (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              {cellDocs.map((d) => (
                <li key={d.id} style={{ margin: '4px 0' }}>
                  <Link to={d.is_meeting ? meetingDetailLink(d.id) : `/assets/${encodeURIComponent(d.id)}`}>
                    {d.title || d.id}
                  </Link>
                  <span style={{ ...s.muted, marginLeft: 8 }}>{d.is_meeting ? '会议' : '文档'}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function ProjectHeader({ project }: { project: MatrixProject }) {
  if (!project.scopeId) return <span title="文档 program 标注">{project.label}</span>;
  return (
    <Link to={projectAxisLink(project.scopeId)} title="在会议项目轴中查看">
      {project.label} ↗
    </Link>
  );
}

function MatrixRowView({ row, projects, max, focusProject, focusCapability, onPick }: {
  row: MatrixRow; projects: MatrixProject[]; max: number;
  focusProject: string | null; focusCapability: string | null; onPick: (projectKey: string) => void;
}) {
  const rowFocused = row.capabilityId === focusCapability;
  return (
    <tr>
      <th scope="row" style={{ ...s.rowHead, background: rowFocused ? '#dbeafe' : '#fff' }}>
        {row.domainName && <span style={s.muted}>{row.domainName} › </span>}
        {row.capabilityName}
      </th>
      {row.cells.map((c, i) => {
        const focused = rowFocused && c.projectKey === focusProject;
        return (
          <td key={c.projectKey} style={s.cell}>
            <button type="button" onClick={() => onPick(c.projectKey)}
              aria-label={`${row.capabilityName} × ${projects[i]?.label}：${c.documentCount} 份`}
              style={{
                width: 44, height: 28, borderRadius: 4, cursor: 'pointer',
                border: focused ? '2px solid #1d4ed8' : c.documentCount ? '1px solid transparent' : '1px dashed #d1d5db',
                background: cellColor(c.documentCount, max), color: c.documentCount / Math.max(1, max) > 0.6 ? '#fff' : '#111827',
              }}>
              {c.documentCount || ''}
            </button>
          </td>
        );
      })}
    </tr>
  );
}
