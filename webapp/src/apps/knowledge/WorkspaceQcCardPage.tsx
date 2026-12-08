// webapp/src/apps/knowledge/QcCardPage.tsx
// 当前工作区的每日体检、范例校准与历史记录。

import { useCallback, useState } from 'react';
import { GoldQcPanel } from './GoldQcPanel';
import { goldQcApi } from './goldQcApi';
import { Pending,useRead } from './useKnowledgeRead';
import { useWorkspaceContext } from '../../shared';
import { knowledgeApi, type QcDay, type QcDimensionDef, type QcDimensionResult } from './knowledgeApi';

const STATUS_STYLE: Record<QcDay['status'], { bg: string; fg: string; text: string }> = {
  ok: { bg: '#dcfce7', fg: '#166534', text: '正常' },
  warn: { bg: '#fef3c7', fg: '#92400e', text: '注意' },
  fail: { bg: '#fee2e2', fg: '#991b1b', text: '异常' },
  na: { bg: '#f3f4f6', fg: '#4b5563', text: '无数据' },
};

function formatValue(def: QcDimensionDef | undefined, d: QcDimensionResult): string {
  if (d.value === null) return '—';
  if (def?.unit === 'count') return String(d.value);
  if (def?.unit === 'hours') return `${d.value} 小时`;
  return `${Math.round(d.value * 1000) / 10}%`;
}

function Badge({ status }: { status: QcDay['status'] }) {
  const s = STATUS_STYLE[status];
  return <span style={{ background: s.bg, color: s.fg, borderRadius: 999, padding: '2px 8px', fontSize: 12 }}>{s.text}</span>;
}

export function WorkspaceQcCardPage() {
  const { workspaceId, loading } = useWorkspaceContext();
  if (loading) return <Pending />;
  return workspaceId ? <WorkspaceQc key={workspaceId} ws={workspaceId} /> : <p role="status">请选择工作区。</p>;
}
function WorkspaceQc({ ws }: { ws: string }) {
  const [revision, setRevision] = useState(0),
    [running, setRunning] = useState(false),
    [actionError, setError] = useState('');
  const read = useCallback(
    (signal: AbortSignal) => Promise.all([knowledgeApi.getQcDaily(14, ws, signal), goldQcApi.read(ws, signal)]),
    [ws, revision],
  );
  const result = useRead(read),
    daily = result?.data?.[0],
    report = result?.data?.[1];
  const defs = daily?.dimensions ?? [],
    days = daily?.days,
    error = actionError || result?.error;
  const reload = () => setRevision((n) => n + 1);
  const runNow = async () => {
    if (running) return;
    setRunning(true);
    setError('');
    try {
      await knowledgeApi.runQc(ws);
      reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };
  const today = days?.[0] ?? null;
  const defByKey = new Map(defs.map((d) => [d.key, d]));

  return (
    <div style={{ padding: '24px 16px', maxWidth: 1080, margin: '0 auto' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <h1 style={{ fontSize: 22, margin: 0 }}>流水线体检卡</h1>
        <button type="button" onClick={runNow} disabled={running} style={{ fontSize: 13 }}>
          {running ? '体检中…' : '立即体检'}
        </button>
      </div>
      <p style={{ color: '#6b7280', fontSize: 13, margin: '4px 0 16px' }}>
        每天自动运行一次，纯代码打分，覆盖会议、知识库和 CEO。
      </p>

      {error && (
        <div role="alert" style={{ color: '#b91c1c' }}>
          加载失败：{error}
        </div>
      )}
      {!error && !days && <div style={{ color: '#6b7280' }}>加载中…</div>}
      {days && days.length === 0 && (
        <div style={{ color: '#6b7280' }}>还没有体检记录，点"立即体检"生成第一份。</div>
      )}

      {today && (
        <>
          <section style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: 16, marginBottom: 16 }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 28 }}>{today.overall ?? '—'}</strong>
              <Badge status={today.status} />
              <span style={{ color: '#6b7280', fontSize: 13 }}>{today.day}</span>
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                gap: 12,
                marginTop: 12,
              }}
            >
              {today.dimensions
                .filter((d) => !d.key.startsWith('gold_'))
                .map((d) => {
                  const def = defByKey.get(d.key);
                  return (
                    <div key={d.key} style={{ border: '1px solid #f3f4f6', borderRadius: 6, padding: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontWeight: 600 }}>{d.label}</span>
                        <Badge status={d.status} />
                      </div>
                      <div style={{ fontSize: 20, margin: '6px 0' }}>
                        {d.score ?? '—'}
                        <span style={{ fontSize: 12, color: '#6b7280' }}> 分</span>
                      </div>
                      <div style={{ fontSize: 12, color: '#374151' }}>
                        {formatValue(def, d)}
                        {typeof d.raw.den === 'number' && d.raw.den > 0 && ` （${d.raw.num}/${d.raw.den}）`}
                      </div>
                      {def && (
                        <div style={{ fontSize: 12, color: '#6b7280', marginTop: 4 }}>
                          {({ app1: '会议', app2: '知识库', app3: 'CEO' } as Record<string, string>)[def.app] ??
                            def.app}{' '}
                          · {def.describe}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </section>

          <section aria-label="最近的体检日报">
            <h2 style={{ fontSize: 16 }}>最近 {days!.length} 份日报</h2>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'collapse', fontSize: 13, minWidth: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>
                      日期
                    </th>
                    <th style={{ textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid #e5e7eb' }}>
                      总分
                    </th>
                    {defs.map((d) => (
                      <th
                        key={d.key}
                        style={{
                          textAlign: 'left',
                          padding: '6px 8px',
                          borderBottom: '1px solid #e5e7eb',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {d.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {days!.map((day) => (
                    <tr key={day.day}>
                      <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{day.day}</td>
                      <td style={{ padding: '6px 8px' }}>{day.overall ?? '—'}</td>
                      {defs.map((def) => {
                        const d = day.dimensions.find((x) => x.key === def.key);
                        const s = STATUS_STYLE[d?.status ?? 'na'];
                        return (
                          <td key={def.key} style={{ padding: '6px 8px', color: s.fg }}>
                            {d?.score ?? '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      {report && <GoldQcPanel ws={ws} report={report} reload={reload} />}
    </div>
  );
}
