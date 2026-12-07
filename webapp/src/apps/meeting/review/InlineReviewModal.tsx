// webapp/src/apps/meeting/review/InlineReviewModal.tsx
// 主视图内联复核浮层（ADR-006 P2.5 / PRD-014 M4.2）：
//   1) proposed 关系：一键确认 / 驳回（经 /api/v1/relations/:id/confirm|reject，human sticky）
//   2) unowned 承诺：搜索并绑定人物（经 /api/v1/commitments/:id/bind-person，写回 aliases sticky）

import { useCallback, useEffect, useState } from 'react';
import { meetingV1Api, type V1PersonOption, type V1ReviewRelation } from '../v1Api';

export type InlineReviewTarget =
  | { kind: 'proposed'; nodeId: string; title: string; meetingId: string | null }
  | { kind: 'unowned'; commitmentId: string; text: string; rawName: string | null; meetingId: string | null };

export interface InlineReviewModalProps {
  target: InlineReviewTarget;
  onClose: () => void;
  onCompleted: () => void;
}

const REL_LABELS: Record<string, string> = {
  supersedes: '推翻', completes: '完成', cancels: '取消', confirms: '证实',
  falsifies: '证伪', resolves: '解决', progresses: '推进', based_on: '基于',
  re_raises: '再提', reuses: '复用', same_as: '相同', validates: '验证', invalidates: '否定',
};

export function InlineReviewModal({ target, onClose, onCompleted }: InlineReviewModalProps) {
  const [relations, setRelations] = useState<V1ReviewRelation[]>([]);
  const [people, setPeople] = useState<V1PersonOption[]>([]);
  const [searchQ, setSearchQ] = useState(target.kind === 'unowned' ? target.rawName ?? '' : '');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadProposed = useCallback(async () => {
    if (target.kind !== 'proposed') return;
    setLoading(true);
    setError(null);
    try {
      const r = await meetingV1Api.listReviewRelations({
        status: 'proposed',
        nodeId: target.nodeId,
        meetingId: target.meetingId,
        limit: 30,
      });
      setRelations(r.items ?? []);
    } catch (e: any) {
      setError(e?.message || '待确认关系加载失败');
    } finally {
      setLoading(false);
    }
  }, [target]);

  const loadPeople = useCallback(async (q: string) => {
    if (target.kind !== 'unowned') return;
    setLoading(true);
    setError(null);
    try {
      const r = await meetingV1Api.listPeople(q.trim() || undefined);
      setPeople(r.items ?? []);
    } catch (e: any) {
      setError(e?.message || '人物列表加载失败');
    } finally {
      setLoading(false);
    }
  }, [target]);

  useEffect(() => {
    if (target.kind === 'proposed') void loadProposed();
    else void loadPeople(searchQ);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  const handleRelationAction = async (relId: string, action: 'confirm' | 'reject') => {
    setBusyId(relId);
    setError(null);
    try {
      if (action === 'confirm') await meetingV1Api.confirmRelation(relId);
      else await meetingV1Api.rejectRelation(relId, 'inline_review');
      setRelations((prev) => prev.filter((x) => x.id !== relId));
      onCompleted();
    } catch (e: any) {
      setError(e?.message || '复核提交失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleBindPerson = async (personId: string) => {
    if (target.kind !== 'unowned') return;
    setBusyId(personId);
    setError(null);
    try {
      await meetingV1Api.bindUnownedCommitment(target.commitmentId, personId);
      onCompleted();
      onClose();
    } catch (e: any) {
      setError(e?.message || '绑定人物失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="inline-review-modal"
      style={{
        position: 'fixed', inset: 0, zIndex: 120,
        background: 'rgba(15, 23, 42, 0.45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%', maxWidth: 560, maxHeight: '82vh', overflowY: 'auto',
          background: 'var(--paper, #fff)', color: 'var(--ink, #111827)',
          borderRadius: 12, border: '1px solid var(--line, #e2e8f0)',
          boxShadow: '0 24px 60px rgba(0,0,0,0.22)',
          padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 14,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontFamily: 'var(--mono, monospace)', fontSize: 10.5, color: 'var(--ink-4, #94a3b8)', textTransform: 'uppercase' }}>
              {target.kind === 'proposed' ? 'INLINE REVIEW · 待确认跨会议关系' : 'INLINE BIND · 无主承诺人物绑定'}
            </div>
            <h3 style={{ margin: '4px 0 0', fontSize: 16, fontWeight: 600 }}>
              {target.kind === 'proposed' ? target.title : target.text}
            </h3>
            {target.kind === 'unowned' && target.rawName && (
              <div style={{ fontSize: 12, color: '#c2410c', marginTop: 4 }}>
                原始未解析人名：<strong>{target.rawName}</strong>（绑定后将自动记入该人物别名，后续重跑不再丢失）
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ border: 0, background: 'transparent', fontSize: 18, cursor: 'pointer', color: 'var(--ink-3, #64748b)' }}
          >
            ×
          </button>
        </div>

        {error && (
          <div style={{ padding: '8px 12px', borderRadius: 6, background: 'rgba(220,38,38,0.1)', color: '#b91c1c', fontSize: 12 }}>
            {error}
          </div>
        )}

        {target.kind === 'proposed' ? (
          loading ? (
            <div style={{ fontSize: 12.5, color: 'var(--ink-3)' }}>正在加载待确认关系…</div>
          ) : relations.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--ink-3)', padding: '12px 0' }}>
              该节点已没有待确认的关系。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {relations.map((r) => (
                <div key={r.id} style={{
                  padding: '12px 14px', borderRadius: 8,
                  border: '1px solid var(--line-2, #e2e8f0)', background: 'var(--paper-2, #f8fafc)',
                  display: 'flex', flexDirection: 'column', gap: 8,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12.5 }}>
                    <span style={{ fontWeight: 600 }}>{r.src.text || r.src.id.slice(0, 8)}</span>
                    <span style={{
                      padding: '1px 7px', borderRadius: 4, fontSize: 11, fontFamily: 'var(--mono, monospace)',
                      background: 'rgba(217,119,6,0.14)', color: '#92400e', fontWeight: 600,
                    }}>
                      {REL_LABELS[r.rel] ?? r.rel}
                    </span>
                    <span style={{ fontWeight: 600 }}>{r.dst.text || r.dst.id.slice(0, 8)}</span>
                    {r.confidence != null && (
                      <span style={{ marginLeft: 'auto', fontFamily: 'var(--mono, monospace)', fontSize: 11, color: 'var(--ink-3)' }}>
                        置信度 {Math.round(r.confidence * 100)}%
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                    人工确认或驳回后将锁定为 <code>human</code>（sticky），后续重跑 staged 不会覆盖。
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => void handleRelationAction(r.id, 'confirm')}
                      style={{
                        padding: '5px 12px', borderRadius: 6, border: 0, cursor: 'pointer',
                        background: '#047857', color: '#fff', fontSize: 12, fontWeight: 600,
                      }}
                    >
                      {busyId === r.id ? '处理中…' : '确认关系'}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => void handleRelationAction(r.id, 'reject')}
                      style={{
                        padding: '5px 12px', borderRadius: 6, border: '1px solid rgba(220,38,38,0.4)',
                        background: 'transparent', color: '#b91c1c', fontSize: 12, cursor: 'pointer',
                      }}
                    >
                      驳回
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void loadPeople(searchQ); }}
                placeholder="输入人物姓名或别名搜索…"
                style={{
                  flex: 1, padding: '7px 10px', borderRadius: 6,
                  border: '1px solid var(--line, #cbd5e1)', fontSize: 13,
                }}
              />
              <button
                type="button"
                onClick={() => void loadPeople(searchQ)}
                style={{
                  padding: '7px 14px', borderRadius: 6, border: '1px solid var(--line, #cbd5e1)',
                  background: 'var(--paper-2, #f8fafc)', fontSize: 12.5, cursor: 'pointer',
                }}
              >
                搜索
              </button>
            </div>
            {loading ? (
              <div style={{ fontSize: 12.5, color: 'var(--ink-3)' }}>正在加载人物花名册…</div>
            ) : people.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--ink-3)' }}>未找到匹配人物，请尝试清空关键词或调整搜索词。</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
                {people.map((p) => (
                  <div key={p.id} style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                    padding: '8px 12px', borderRadius: 7, border: '1px solid var(--line-2, #e2e8f0)',
                  }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                      {(p.role || p.org) && (
                        <div style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>{[p.role, p.org].filter(Boolean).join(' · ')}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busyId === p.id}
                      onClick={() => void handleBindPerson(p.id)}
                      style={{
                        padding: '5px 11px', borderRadius: 6, border: 0, cursor: 'pointer',
                        background: 'var(--accent, #23685c)', color: '#fff', fontSize: 12, fontWeight: 600,
                      }}
                    >
                      {busyId === p.id ? '绑定中…' : '绑定此人'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
