// webapp/src/apps/knowledge/KnowledgeOpsViews.tsx
// A3.6 纯渲染视图：文档节点、节点详情、路由/概念管理、入库进度、运行状况
import React, { useState } from 'react';
import type { QcDay } from './knowledgeApi';
import { IngestLegend, IngestTrendChart } from './KnowledgeCharts';
import { formatPivotCellLabel, type KnowledgeSourceKind } from './pivotModel';

export interface KnowledgeNodeItem {
  id: string;
  kind: KnowledgeSourceKind;
  title: string;
  at: string | null;
  subjects: string[];
  signalTier: string | null;
  pinned: boolean;
  facets: string[];
  parties: string[];
  groupId: string | null;
  confidentiality: string | null;
  lineKeys: string[];
  reviewReason: string | null;
  /** 会议信号的子类型；其他类型没有 */
  signalType?: string | null;
}

export interface RegistryEntryItem {
  id: string;
  kind: 'axis' | 'topic' | 'entity';
  name: string;
  state: 'candidate' | 'confirmed' | 'rejected' | 'merged';
  axis: string | null;
  aliases: string[];
}

export interface IngestProgressData {
  meeting: { ingested: number };
  document: { ingested: number; archiveRecords: number; cited: number; factsDeferred: number };
  discussion: { ingested: number; sourceConnected: boolean };
}

export interface DailyIngestRow {
  day: string;
  meeting: number;
  document: number;
  discussion: number;
}

export interface IngestPinRow {
  origin: string;
  key: string;
  assetId: string | null;
  title: string | null;
  status: string;
}

export interface IngestFailureRow {
  kind: string;
  assetId: string;
  failureId: string;
  stage: string;
  at: string | null;
}

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--kb-line, #e5e7eb)',
  borderRadius: 10,
  padding: 14,
  background: 'var(--kb-surface, #fff)',
};

const btnStyle: React.CSSProperties = {
  fontSize: 12,
  padding: '3px 9px',
  borderRadius: 5,
  border: '1px solid var(--kb-line, #d1d5db)',
  background: 'var(--kb-surface, #fff)',
  color: 'var(--kb-ink-2, #374151)',
  cursor: 'pointer',
};

/* ---------- 1. 文档节点表 ---------- */
export function DocumentsTableView({
  items,
  onTogglePin,
  onOpenNode,
  lineLabels,
  editable,
  onOpenStoryline,
  onRemoveFromStoryline,
  busyKey,
  selectedIds,
  onToggleSelect,
}: {
  items: KnowledgeNodeItem[];
  onTogglePin: (id: string, nextPinned: boolean) => void;
  onOpenNode?: (id: string) => void;
  lineLabels?: Map<string, string>;
  editable?: boolean;
  onOpenStoryline?: (lineKey: string) => void;
  onRemoveFromStoryline?: (docId: string, lineKey: string) => void;
  busyKey?: string | null;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
}) {
  const selectable = Boolean(onToggleSelect);
  if (items.length === 0) {
    return (
      <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13, border: '1px dashed var(--kb-line, #d1d5db)', borderRadius: 8, padding: 20, textAlign: 'center' }}>
        当前条件下没有文档节点。
      </div>
    );
  }
  return (
    <div style={{ overflow: 'auto', border: '1px solid var(--kb-line, #e5e7eb)', borderRadius: 8, background: 'var(--kb-surface, #fff)' }}>
      <table className="kb-card-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ background: 'var(--kb-surface-2, #f9fafb)', borderBottom: '1px solid var(--kb-line, #e5e7eb)', textAlign: 'left', color: 'var(--kb-ink-2, #4b5563)' }}>
            {selectable && <th style={{ padding: '8px 6px' }} />}
            <th style={{ padding: '8px 12px' }}>标题</th>
            <th style={{ padding: '8px 10px' }}>信号</th>
            <th style={{ padding: '8px 10px' }}>密级</th>
            <th style={{ padding: '8px 10px' }}>日期</th>
            <th style={{ padding: '8px 10px' }}>关联故事线</th>
            <th style={{ padding: '8px 10px', textAlign: 'right' }}>操作</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} style={{ borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
              {selectable && (
                <td style={{ padding: '8px 6px' }}>
                  <input
                    type="checkbox"
                    aria-label={`选择文档 ${item.title}`}
                    checked={selectedIds?.has(item.id) ?? false}
                    onChange={() => onToggleSelect?.(item.id)}
                  />
                </td>
              )}
              <td className="kb-doc-title" style={{ padding: '8px 12px', fontWeight: 500 }}>
                {onOpenNode ? (
                  <button
                    type="button"
                    onClick={() => onOpenNode(item.id)}
                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer', textAlign: 'left', fontWeight: 500 }}
                  >
                    {item.title}
                  </button>
                ) : (
                  item.title
                )}
                {item.pinned && (
                  <span style={{ marginLeft: 6, fontSize: 11, padding: '1px 6px', borderRadius: 999, background: 'var(--kb-amber-soft, #fef3c7)', color: 'var(--kb-amber, #b45309)' }}>
                    关键
                  </span>
                )}
              </td>
              <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>{item.signalTier ? formatPivotCellLabel('signalTier', item.signalTier) : '—'}</td>
              <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>{item.confidentiality ? formatPivotCellLabel('confidential', item.confidentiality) : '公开'}</td>
              <td style={{ padding: '8px 10px', color: 'var(--kb-ink-3, #6b7280)', whiteSpace: 'nowrap' }}>{item.at ? item.at.slice(0, 10) : '—'}</td>
              <td style={{ padding: '8px 10px', color: 'var(--kb-ink-3, #6b7280)' }}>
                {item.lineKeys.length === 0 ? (
                  <span>待归属</span>
                ) : onOpenStoryline ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {item.lineKeys.map((lk) => {
                      const kId = `${item.id}:${lk}`;
                      return (
                        <span
                          key={lk}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            fontSize: 11,
                            padding: '2px 7px',
                            borderRadius: 999,
                            background: 'var(--kb-surface-2, #f3f4f6)',
                            border: '1px solid var(--kb-line, #e5e7eb)',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => onOpenStoryline(lk)}
                            style={{ background: 'none', border: 'none', padding: 0, fontSize: 11, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer' }}
                          >
                            {lineLabels?.get(lk) ?? lk}
                          </button>
                          {editable && onRemoveFromStoryline && (
                            <button
                              type="button"
                              title="从此故事线移出"
                              aria-label={`将 ${item.title} 从 ${lineLabels?.get(lk) ?? lk} 移出`}
                              disabled={busyKey === kId}
                              onClick={() => onRemoveFromStoryline(item.id, lk)}
                              style={{
                                background: 'none',
                                border: 'none',
                                padding: '0 2px',
                                fontSize: 11,
                                color: 'var(--kb-rose, #b91c1c)',
                                cursor: 'pointer',
                                lineHeight: 1,
                              }}
                            >
                              ×
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <span>{item.lineKeys.length} 条</span>
                )}
              </td>
              <td style={{ padding: '8px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                <button type="button" style={btnStyle} onClick={() => onTogglePin(item.id, !item.pinned)}>
                  {item.pinned ? '取消关键' : '设为关键'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- 2. 节点详情 ---------- */
export function NodeDetailView({
  node,
  onTogglePin,
  onDelete,
  deleting = false,
  onOpenStoryline,
}: {
  node: KnowledgeNodeItem;
  onTogglePin?: (nextPinned: boolean) => void;
  onDelete?: () => void;
  deleting?: boolean;
  onOpenStoryline?: (lineKey: string) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <section style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ fontSize: 18, margin: '0 0 6px' }}>{node.title}</h2>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--kb-ink-2, #4b5563)' }}>
              <span>类型：{formatPivotCellLabel('nodeType', node.kind)}</span>
              <span>日期：{node.at ? node.at.slice(0, 10) : '无日期'}</span>
              <span>信号：{node.signalTier ? formatPivotCellLabel('signalTier', node.signalTier) : '未知'}</span>
              <span>密级：{node.confidentiality ? formatPivotCellLabel('confidential', node.confidentiality) : '公开'}</span>
            </div>
          </div>
          {node.kind === 'document' && (onTogglePin || onDelete) && (
            <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
              {onTogglePin && (
                <button type="button" style={btnStyle} onClick={() => onTogglePin(!node.pinned)}>
                  {node.pinned ? '取消关键节点' : '设为关键节点'}
                </button>
              )}
              {onDelete && (
                <button type="button" disabled={deleting}
                  style={{ ...btnStyle, background: 'var(--kb-rose-soft, #fef2f2)', color: 'var(--kb-rose, #b91c1c)', borderColor: 'var(--kb-rose-soft, #fecaca)' }}
                  onClick={onDelete}>
                  {deleting ? '删除中…' : '删除文档节点'}
                </button>
              )}
            </div>
          )}
        </div>

        {node.reviewReason && (
          <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 6, background: 'var(--kb-amber-soft, #fffbeb)', color: 'var(--kb-amber, #b45309)', fontSize: 12 }}>
            复核提示：{node.reviewReason}
          </div>
        )}
      </section>

      <section style={cardStyle}>
        <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>坐标与分面</h3>
        <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div>主体：{node.subjects.length ? node.subjects.join('、') : '—'}</div>
          <div>相关方：{node.parties.length ? node.parties.join('、') : '—'}</div>
          <div>分面：{node.facets.length ? node.facets.join('、') : '—'}</div>
        </div>
      </section>

      <section style={cardStyle}>
        <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>所属故事线（{node.lineKeys.length} 条）</h3>
        {node.lineKeys.length === 0 ? (
          <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>尚未归入任何故事线。</div>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
            {node.lineKeys.map((lk) => (
              <li key={lk} style={{ margin: '4px 0' }}>
                {onOpenStoryline ? (
                  <button
                    type="button"
                    onClick={() => onOpenStoryline(lk)}
                    style={{ background: 'none', border: 'none', padding: 0, color: 'var(--kb-accent, #1d4ed8)', cursor: 'pointer' }}
                  >
                    {lk}
                  </button>
                ) : (
                  lk
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ---------- 3. 路由 / 概念注册表管理 ---------- */
export function RoutesRegistryView({
  entries,
  onDecide,
  onAddAlias,
}: {
  entries: RegistryEntryItem[];
  onDecide: (id: string, state: 'confirmed' | 'rejected') => void;
  onAddAlias: (id: string, alias: string) => void;
}) {
  const [aliasDrafts, setAliasDrafts] = useState<Record<string, string>>({});
  const candidates = entries.filter((e) => e.state === 'candidate');
  const active = entries.filter((e) => e.state !== 'candidate');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <section style={cardStyle}>
        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>待复核候选（{candidates.length}）</h2>
        {candidates.length === 0 ? (
          <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>当前没有待复核的概念或主体候选。</div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {candidates.map((c) => (
              <li
                key={c.id}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 6, background: 'var(--kb-amber-soft, #fffbeb)', fontSize: 13 }}
              >
                <div>
                  <strong>{c.name}</strong>
                  <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>
                    {c.kind}{c.axis ? ` / ${c.axis}` : ''}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0, whiteSpace: 'nowrap' }}>
                  <button type="button" style={{ ...btnStyle, background: 'var(--kb-sage-soft, #ecfdf5)', color: 'var(--kb-sage, #047857)', borderColor: 'var(--kb-sage-soft, #a7f3d0)' }} onClick={() => onDecide(c.id, 'confirmed')}>
                    确认
                  </button>
                  <button type="button" style={{ ...btnStyle, background: 'var(--kb-rose-soft, #fef2f2)', color: 'var(--kb-rose, #b91c1c)', borderColor: 'var(--kb-rose-soft, #fecaca)' }} onClick={() => onDecide(c.id, 'rejected')}>
                    驳回
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section style={cardStyle}>
        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>已登记概念 / 主体 / 议题（{active.length}）</h2>
        {active.length === 0 ? (
          <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>暂无已登记条目。</div>
        ) : (
          <table className="kb-card-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--kb-line, #e5e7eb)', color: 'var(--kb-ink-3, #6b7280)' }}>
                <th style={{ padding: '6px 8px' }}>规范名</th>
                <th style={{ padding: '6px 8px' }}>类型 / 轴</th>
                <th style={{ padding: '6px 8px' }}>状态</th>
                <th style={{ padding: '6px 8px' }}>别名</th>
                <th style={{ padding: '6px 8px' }}>追加别名</th>
              </tr>
            </thead>
            <tbody>
              {active.map((e) => (
                <tr key={e.id} style={{ borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
                  <td style={{ padding: '6px 8px', fontWeight: 500 }}>{e.name}</td>
                  <td style={{ padding: '6px 8px', color: 'var(--kb-ink-3, #6b7280)' }}>{e.kind}{e.axis ? ` · ${e.axis}` : ''}</td>
                  <td style={{ padding: '6px 8px' }}>{e.state}</td>
                  <td className="kb-card-wide" style={{ padding: '6px 8px', color: 'var(--kb-ink-2, #4b5563)' }}>{e.aliases.length ? e.aliases.join('、') : '—'}</td>
                  <td style={{ padding: '6px 8px' }}>
                    <div style={{ display: 'inline-flex', gap: 4 }}>
                      <input
                        type="text"
                        placeholder="新别名"
                        value={aliasDrafts[e.id] ?? ''}
                        onChange={(ev) => setAliasDrafts({ ...aliasDrafts, [e.id]: ev.target.value })}
                        style={{ padding: '2px 6px', borderRadius: 4, border: '1px solid var(--kb-line, #d1d5db)', fontSize: 12, width: 100 }}
                      />
                      <button
                        type="button"
                        style={btnStyle}
                        onClick={() => {
                          const v = (aliasDrafts[e.id] ?? '').trim();
                          if (!v) return;
                          onAddAlias(e.id, v);
                          setAliasDrafts({ ...aliasDrafts, [e.id]: '' });
                        }}
                      >
                        添加
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

/* ---------- 4. 入库进度 ---------- */
export function IngestProgressView({
  progress,
  daily,
  pins,
  failures,
  variant = 'classic',
  pinsPager,
  failuresPager,
}: {
  progress: IngestProgressData;
  daily: DailyIngestRow[];
  pins: IngestPinRow[];
  failures: IngestFailureRow[];
  /** studio：/kb 新壳里用 KPI 卡 + 堆叠柱；classic：旧 /knowledge 路由原样 */
  variant?: 'classic' | 'studio';
  pinsPager?: React.ReactNode;
  failuresPager?: React.ReactNode;
}) {
  const discussionFoot = progress.discussion.sourceConnected ? '已接入自动同步' : '尚未开启自动同步（A0.5 预演中）';
  const studioTop = (
    <>
      <div className="kb-kpi-grid kb-kpi-grid-3" role="group" aria-label="三类来源入库">
        <div className="kb-kpi-card is-static">
          <div className="kb-kpi-label">
            <span>
              <i className="kb-swatch kb-series-meeting" /> 会议来源
            </span>
          </div>
          <div className="kb-kpi-value">{progress.meeting.ingested}</div>
          <div className="kb-kpi-foot">已入库可见会议资产</div>
        </div>
        <div className="kb-kpi-card is-static">
          <div className="kb-kpi-label">
            <span>
              <i className="kb-swatch kb-series-document" /> 文档来源
            </span>
          </div>
          <div className="kb-kpi-value">{progress.document.ingested}</div>
          <div className="kb-kpi-foot">
            归档记录 {progress.document.archiveRecords} · 已引述 {progress.document.cited} · 受限延后 {progress.document.factsDeferred}
          </div>
        </div>
        <div className="kb-kpi-card is-static">
          <div className="kb-kpi-label">
            <span>
              <i className="kb-swatch kb-series-discussion" /> 群讨论来源
            </span>
          </div>
          <div className="kb-kpi-value">{progress.discussion.ingested}</div>
          <div className="kb-kpi-foot">{discussionFoot}</div>
        </div>
      </div>
      <section className="kb-panel" aria-labelledby="kb-ingest-daily-title">
        <div className="kb-panel-head">
          <h2 className="kb-panel-title" id="kb-ingest-daily-title">
            近 {daily.length} 天入库
          </h2>
          <IngestLegend />
        </div>
        {daily.length > 0 ? <IngestTrendChart rows={daily} height={168} /> : <div className="kb-empty">这段时间没有入库记录</div>}
      </section>
    </>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: variant === 'studio' ? 20 : 16 }}>
      {variant === 'studio' ? studioTop : (<>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        <div style={cardStyle}>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>会议来源</div>
          <div style={{ fontSize: 26, fontWeight: 700, marginTop: 4 }}>{progress.meeting.ingested}</div>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 4 }}>已入库可见会议资产</div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>文档来源</div>
          <div style={{ fontSize: 26, fontWeight: 700, marginTop: 4 }}>{progress.document.ingested}</div>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 4 }}>
            归档记录 {progress.document.archiveRecords} · 已引述 {progress.document.cited} · 受限延后 {progress.document.factsDeferred}
          </div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>群讨论来源</div>
          <div style={{ fontSize: 26, fontWeight: 700, marginTop: 4 }}>{progress.discussion.ingested}</div>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 4 }}>
            {discussionFoot}
          </div>
        </div>
      </div>

      <section style={cardStyle}>
        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>近 {daily.length} 天每日入库统计</h2>
        <div style={{ overflow: 'auto', maxHeight: 260 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--kb-line, #e5e7eb)', color: 'var(--kb-ink-3, #6b7280)' }}>
                <th style={{ padding: '5px 8px' }}>日期</th>
                <th style={{ padding: '5px 8px' }}>会议</th>
                <th style={{ padding: '5px 8px' }}>文档</th>
                <th style={{ padding: '5px 8px' }}>群讨论</th>
              </tr>
            </thead>
            <tbody>
              {[...daily].reverse().map((d) => (
                <tr key={d.day} style={{ borderBottom: '1px solid var(--kb-line-soft, #f3f4f6)' }}>
                  <td style={{ padding: '5px 8px' }}>{d.day}</td>
                  <td style={{ padding: '5px 8px' }}>{d.meeting}</td>
                  <td style={{ padding: '5px 8px' }}>{d.document}</td>
                  <td style={{ padding: '5px 8px' }}>{d.discussion}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      </>)}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: 12 }}>
        <section style={cardStyle}>
          <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>关键文档（Pin，{pins.length}）</h2>
          {pins.length === 0 ? (
            <div style={{ color: 'var(--kb-ink-3, #6b7280)', fontSize: 13 }}>暂无关键文档记录。</div>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
              {pins.map((p) => (
                <li key={`${p.origin}:${p.key}`} style={{ margin: '4px 0' }}>
                  <span>{p.title || p.key}</span>
                  <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>[{p.origin} · {p.status}]</span>
                </li>
              ))}
            </ul>
          )}
          {pinsPager}
        </section>

        <section style={cardStyle}>
          <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>入库失败清单（{failures.length}）</h2>
          {failures.length === 0 ? (
            <div style={{ color: 'var(--kb-sage, #047857)', fontSize: 13 }}>当前工作区无未处理入库失败项。</div>
          ) : (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
              {failures.map((f) => (
                <li key={`${f.stage}:${f.failureId}`} style={{ margin: '4px 0' }}>
                  <code>{f.stage}</code> · {f.assetId}
                  <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }}>{f.at ? f.at.slice(0, 16) : ''}</span>
                </li>
              ))}
            </ul>
          )}
          {failuresPager}
        </section>
      </div>
    </div>
  );
}

/* ---------- 5. 运行状况 ---------- */
export const FAILURE_PAGE_SIZE = 100;

export function RunsStatusView({
  latestQc,
  failureCount,
  resplitCount,
  reviewCount,
  onTriggerQc,
  runningQc = false,
}: {
  latestQc: QcDay | null | undefined;
  failureCount: number | null;
  resplitCount: number | null;
  reviewCount: number | null;
  onTriggerQc?: () => void;
  runningQc?: boolean;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <div style={cardStyle}>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>最新每日质检</div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>
            {latestQc === undefined ? '—' : latestQc?.overall != null ? `${Math.round(latestQc.overall)} 分` : '暂无记录'}
          </div>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 4 }}>
            {latestQc === undefined ? '暂未获取' : latestQc ? `${latestQc.day} · 状态 ${latestQc.status}` : '尚未运行每日体检'}
          </div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>入库失败项</div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: failureCount > 0 ? 'var(--kb-rose, #b91c1c)' : 'var(--kb-sage, #047857)' }}>
            {failureCount == null ? '—' : failureCount >= FAILURE_PAGE_SIZE ? `至少 ${failureCount}` : failureCount}
          </div>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 4 }}>死信队列 + 分析失败</div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>待重拆队列</div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>{resplitCount ?? '—'}</div>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 4 }}>等待重新拆分的讨论</div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)' }}>待人工复核</div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>{reviewCount ?? '—'}</div>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 4 }}>故事线/实体待确认项</div>
        </div>
      </div>

      {onTriggerQc && (
        <div>
          <button
            type="button"
            disabled={runningQc}
            onClick={onTriggerQc}
            style={{ padding: '7px 14px', borderRadius: 6, border: 'none', background: 'var(--kb-accent, #2563eb)', color: 'var(--kb-on-accent, #fff)', fontWeight: 600, cursor: 'pointer', fontSize: 13 }}
          >
            {runningQc ? '体检运行中…' : '立即触发一次工作区质检'}
          </button>
        </div>
      )}
    </div>
  );
}
