// Situation · ③ Rubric 矩阵
// 数据源: /api/v1/ceo/situation/rubric → { dimensions: string[], rows: [{stakeholderName, kind, scores, avg}] }
// fallback: forceMock=true 或 API 空 / 单行无 stakeholder 时, 用 _situationFixtures.RUBRIC_*

import { EmptyHint } from '../_shared/DataState';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { RUBRIC_DIMS, RUBRIC_ROWS } from './_situationFixtures';
import { useGlobalScope } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';
import { useForceMock } from '../../../../prototype/meeting/_mockToggle';

interface RubricApi {
  dimensions: string[];
  rows: Array<{
    stakeholderName: string;
    kind: string;
    scores: Record<string, number>;
    evidence?: Record<string, string>;
    avg: number;
    computedAt?: string | null;
  }>;
}

function scoreClass(s: number): { bg: string; ink: string } {
  if (s >= 7.5) return { bg: 'rgba(95,163,158,0.5)', ink: '#A5DDD7' };
  if (s >= 6) return { bg: 'rgba(196,155,77,0.5)', ink: '#FFE7BA' };
  return { bg: 'rgba(196,106,80,0.5)', ink: '#FFB89A' };
}

export function RubricMatrix() {
  const forceMock = useForceMock();
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');
  const [api, setApi] = useState<RubricApi | null>(null);
  const [expandedRow, setExpandedRow] = useState<number | null>(0);

  useEffect(() => {
    if (forceMock) return;
    let cancelled = false;
    fetch(`/api/v1/ceo/situation/rubric${buildScopeQuery(scopeIds)}`)
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setApi(d as RubricApi); })
      .catch(() => { if (!cancelled) setApi({} as RubricApi); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, forceMock]);

  const { dims, rows } = useMemo(() => {
    // API 数据可用条件: 有 dimensions + rows 且至少 1 行有效主体（含「全局综合」/具体项目/具名利益方）
    const hasNamedActor = api?.rows?.some((r) => r.stakeholderName && r.stakeholderName !== '匿名') ?? false;
    if (forceMock || !api?.rows || api.rows.length === 0 || !hasNamedActor) {
      // fixture 路径: scores ∈ [0..10]
      return {
        dims: RUBRIC_DIMS,
        rows: RUBRIC_ROWS.map((r) => ({
          who: r.who,
          sub: r.sub,
          date: null as string | null,
          scores: r.scores,
          evidence: {} as Record<string, string>,
          avg: r.scores.reduce((a, b) => a + b, 0) / r.scores.length,
        })),
      };
    }
    // API 路径: scores ∈ [0..1], 转 [0..10] 显示
    const dimsApi = api.dimensions ?? [];
    return {
      dims: dimsApi,
      rows: api.rows.map((r) => ({
        who: r.stakeholderName,
        sub: r.kind,
        date: r.computedAt ? String(r.computedAt).slice(5, 10) : null,
        scores: dimsApi.map((d) => Number(((r.scores[d] ?? 0) * 10).toFixed(1))),
        evidence: r.evidence ?? {},
        avg: Number((r.avg * 10).toFixed(1)),
      })),
    };
  }, [forceMock, api]);

  if (!forceMock && !(api?.rows?.some((r) => r.stakeholderName && r.stakeholderName !== '匿名'))) {
    return <EmptyHint>{api ? '暂无 Rubric 评分（运行 situation-rubric 后生成）' : '加载中…'}</EmptyHint>;
  }
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', minWidth: 520, borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', padding: '8px 10px', fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(253,243,212,0.5)', letterSpacing: '0.15em', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,200,87,0.18)', width: '22%' }}>
              评估主体
            </th>
            {dims.map((d, i) => (
              <th key={i} style={{ textAlign: 'center', padding: '8px 6px', fontFamily: 'var(--mono)', fontSize: 9.5, color: '#FFC857', letterSpacing: '0.1em', borderBottom: '1px solid rgba(255,200,87,0.18)' }}>
                {d}
              </th>
            ))}
            <th style={{ textAlign: 'right', padding: '8px 10px', fontFamily: 'var(--mono)', fontSize: 10, color: 'rgba(253,243,212,0.5)', letterSpacing: '0.15em', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,200,87,0.18)', width: '8%' }}>
              均分
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const hasEvidence = Object.keys(r.evidence).length > 0;
            const isOpen = expandedRow === i && hasEvidence;
            return (
              <Fragment key={i}>
                <tr
                  onClick={() => hasEvidence && setExpandedRow(isOpen ? null : i)}
                  style={{ cursor: hasEvidence ? 'pointer' : 'default' }}
                  title={hasEvidence ? '点击展开/收起各维度评分依据' : undefined}
                >
                  <td style={{ padding: '10px 10px', fontSize: 12.5, color: '#FDF3D4', borderBottom: isOpen ? 'none' : '1px solid rgba(255,200,87,0.08)' }}>
                    <div style={{ fontFamily: 'var(--serif)', fontStyle: 'italic', fontWeight: 600 }}>
                      {r.who}
                      {hasEvidence && (
                        <span style={{ marginLeft: 5, fontFamily: 'var(--mono)', fontStyle: 'normal', fontSize: 9, color: 'rgba(255,200,87,0.7)' }}>
                          {isOpen ? '▾' : '▸'}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 10, color: 'rgba(253,243,212,0.5)', marginTop: 2 }}>
                      {r.sub}{r.date ? ` · ${r.date}` : ''}
                    </div>
                  </td>
                  {r.scores.map((s, j) => {
                    const cls = scoreClass(s);
                    return (
                      <td key={j} style={{ padding: '6px 6px', textAlign: 'center', borderBottom: isOpen ? 'none' : '1px solid rgba(255,200,87,0.08)' }}>
                        <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: cls.ink, fontWeight: 600, marginBottom: 3 }}>
                          {s.toFixed(1)}
                        </div>
                        <div style={{ height: 3, background: 'rgba(0,0,0,0.3)', borderRadius: 99, overflow: 'hidden' }}>
                          <i style={{ display: 'block', height: '100%', width: `${s * 10}%`, background: cls.bg }} />
                        </div>
                      </td>
                    );
                  })}
                  <td style={{ padding: '10px 10px', textAlign: 'right', fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 16, fontWeight: 600, color: scoreClass(r.avg).ink, borderBottom: isOpen ? 'none' : '1px solid rgba(255,200,87,0.08)' }}>
                    {r.avg.toFixed(1)}
                  </td>
                </tr>
                {isOpen && (
                  <tr>
                    <td colSpan={dims.length + 2} style={{ padding: '6px 12px 12px', background: 'rgba(255,200,87,0.04)', borderBottom: '1px solid rgba(255,200,87,0.14)' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        {dims.map((d) => r.evidence[d] ? (
                          <div key={d} style={{ fontSize: 11.5, lineHeight: 1.5, color: 'rgba(253,243,212,0.82)' }}>
                            <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: '#FFC857', marginRight: 6 }}>[{d}]</span>
                            {r.evidence[d]}
                          </div>
                        ) : null)}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
