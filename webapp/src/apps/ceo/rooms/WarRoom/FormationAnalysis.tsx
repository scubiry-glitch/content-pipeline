// War Room · ④/⑤ 阵型分析 (Tabs)
// 来源: 07-archive/会议纪要 (20260501)/war-room.html .gaps + .sparks
// R2-5: Sparks tab 升级为 3D 翻面卡 + reroll 骰子动画 + 后端真数据

import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ceoPlanningApi } from '../../planning/planningApi';
import { ceoPlanningLink } from '../../../../shared/appLinks';
import { newUuid } from '../../../../shared/newUuid';
import { GAPS, type GapCard } from './_warRoomFixtures';
import { SparkCard, type SparkRow } from './SparkCardComponent';
import { useForceMock } from '../../../../prototype/meeting/_mockToggle';
import { useGlobalScope } from '../../shared/GlobalScopeFilter';
import { EmptyHint } from '../_shared/DataState';

interface Props {
  gaps?: GapCard[];
}

const DICE = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];

export function FormationAnalysis({ gaps: propGaps }: Props) {
  const navigate = useNavigate();
  const forceMock = useForceMock();
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');
  const [apiGaps, setApiGaps] = useState<GapCard[] | null>(null);
  const [tab, setTab] = useState<'gaps' | 'sparks'>('gaps');
  const [gapBusyIdx, setGapBusyIdx] = useState<number | null>(null);
  const [gapNotice, setGapNotice] = useState<string | null>(null);

  // 阵型缺口：读 /war-room/gaps（来自 ceo_formation_snapshots），不再默认显示示例
  useEffect(() => {
    if (forceMock || propGaps) return;
    let cancelled = false;
    const q = scopeIds.length === 1 ? `?scopeId=${encodeURIComponent(scopeIds[0])}` : '';
    fetch(`/api/v1/ceo/war-room/gaps${q}`)
      .then((r) => r.json())
      .then((d: { items?: GapCard[] }) => { if (!cancelled) setApiGaps(d.items ?? []); })
      .catch(() => { if (!cancelled) setApiGaps([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, forceMock, propGaps]);

  const gaps: GapCard[] | null = propGaps ?? (forceMock ? GAPS : apiGaps);
  const [sparks, setSparks] = useState<SparkRow[]>([]);
  const [notice, setNotice] = useState('');
  const [seed, setSeed] = useState(0);
  const [rolling, setRolling] = useState(false);
  const [diceFace, setDiceFace] = useState(2);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (tab !== 'sparks') return;
    let cancelled = false;
    setLoading(true);
    fetch(`/api/v1/ceo/war-room/sparks?seed=${seed}&limit=4`)
      .then((r) => r.json())
      .then((d: { items: SparkRow[] }) => {
        if (cancelled) return;
        setSparks(d.items ?? []);
        setLoading(false);
      })
      .catch(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [tab, seed]);

  const reroll = () => {
    if (rolling) return;
    setRolling(true);
    let i = 0;
    const id = setInterval(() => {
      setDiceFace(i % 6);
      i++;
      if (i > 11) {
        clearInterval(id);
        setRolling(false);
        setSeed((s) => s + 1);
      }
    }, 80);
  };

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        {(['gaps', 'sparks'] as const).map((id) => {
          const isActive = tab === id;
          const label = id === 'gaps' ? '⚠️ 阵型缺口 · 现状诊断' : '💡 灵光一闪 · 未来组合';
          return (
            <button
              key={id}
              onClick={() => setTab(id)}
              style={{
                padding: '7px 14px',
                border: `1px solid ${isActive ? '#D64545' : 'rgba(214,69,69,0.2)'}`,
                background: isActive ? 'rgba(214,69,69,0.15)' : 'transparent',
                color: isActive ? '#F5D9D9' : 'rgba(245,217,217,0.6)',
                fontFamily: 'var(--serif)',
                fontStyle: isActive ? 'normal' : 'italic',
                fontSize: 12.5,
                fontWeight: isActive ? 600 : 500,
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {tab === 'gaps' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {gapNotice && (
            <div
              role="status"
              style={{
                padding: '7px 12px',
                background: 'rgba(166,204,154,0.1)',
                border: '1px solid rgba(166,204,154,0.35)',
                borderRadius: 4,
                fontFamily: 'var(--mono)',
                fontSize: 11,
                color: '#A6CC9A',
              }}
            >
              {gapNotice} ·{' '}
              <Link to={ceoPlanningLink()} style={{ color: '#FFE7BA', textDecoration: 'underline' }}>
                查看本周安排
              </Link>
            </div>
          )}
          {(!gaps || gaps.length === 0) && (
            <EmptyHint>{gaps ? '暂无团队阵型，请先生成阵型分析' : '加载中…'}</EmptyHint>
          )}
          {(gaps ?? []).map((g, i) => (
            <div
              key={i}
              style={{
                padding: '10px 12px',
                background: 'rgba(214,69,69,0.05)',
                border: '1px solid rgba(214,69,69,0.18)',
                borderRadius: 4,
              }}
            >
              <div
                style={{
                  fontSize: 12.5,
                  color: '#F5D9D9',
                  lineHeight: 1.55,
                  marginBottom: 8,
                }}
                dangerouslySetInnerHTML={{
                  __html: g.text.replace(/<b>(.+?)<\/b>/g, '<b style="color:#FFB89A;font-weight:600;">$1</b>'),
                }}
              />
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    fontFamily: 'var(--serif)',
                    fontStyle: 'italic',
                    fontSize: 11.5,
                    color: '#FFB89A',
                  }}
                >
                  → {g.action}
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    disabled={gapBusyIdx === i}
                    onClick={async () => {
                      setGapBusyIdx(i);
                      setGapNotice(null);
                      try {
                        const slug = `manual:${newUuid()}`;
                        const plainText = g.text.replace(/<[^>]+>/g, '').slice(0, 160);
                        await ceoPlanningApi.saveItem(slug, {
                          state: 'planned',
                          title: g.action || plainText,
                          nextStep: plainText,
                          scopeId: scopeIds.length === 1 ? scopeIds[0] : null,
                        });
                        setGapNotice(`已加入本周安排：${g.action}`);
                      } catch (err) {
                        setGapNotice(err instanceof Error ? err.message : '加入安排失败');
                      } finally {
                        setGapBusyIdx(null);
                      }
                    }}
                    style={{
                      fontFamily: 'var(--mono)',
                      fontSize: 10,
                      padding: '3px 9px',
                      background: 'rgba(200,161,92,0.12)',
                      border: '1px solid rgba(200,161,92,0.4)',
                      color: '#FFE7BA',
                      borderRadius: 3,
                      cursor: gapBusyIdx === i ? 'wait' : 'pointer',
                    }}
                  >
                    + 加入本周安排
                  </button>
                  <button
                    type="button"
                    disabled={gapBusyIdx === i}
                    onClick={async () => {
                      setGapBusyIdx(i);
                      setGapNotice(null);
                      try {
                        const topicText = (g.action && g.action.length >= 4 ? g.action : g.text.replace(/<[^>]+>/g, '')).slice(0, 120);
                        const res = await fetch('/api/v1/ceo/war-room/sandbox', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            start: true, topicText,
                            scopeId: scopeIds.length === 1 ? scopeIds[0] : null,
                          }),
                        });
                        if (!res.ok) throw new Error(`${res.status} 创建推演失败`);
                        const created = (await res.json()) as { id: string; startError?: string };
                        navigate(`/ceo/internal/ceo/war-room/sandbox/${created.id}`, { state: { startError: created.startError } });
                      } catch (err) {
                        setGapNotice(err instanceof Error ? err.message : '创建推演失败');
                      } finally {
                        setGapBusyIdx(null);
                      }
                    }}
                    style={{
                      fontFamily: 'var(--mono)',
                      fontSize: 10,
                      padding: '3px 9px',
                      background: 'rgba(214,69,69,0.15)',
                      border: '1px solid rgba(214,69,69,0.45)',
                      color: '#F5D9D9',
                      borderRadius: 3,
                      cursor: gapBusyIdx === i ? 'wait' : 'pointer',
                    }}
                  >
                    ⚔️ 发起兵棋推演
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'sparks' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <span
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 9.5,
                color: 'rgba(245,217,217,0.5)',
                letterSpacing: 0.2,
              }}
            >
              基于本工作区真实会议记录与跨议题心智模型组合 · 第 {(seed % 3) + 1}/3 组
            </span>
            <button
              onClick={reroll}
              disabled={rolling}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 12px',
                background: 'rgba(200,161,92,0.1)',
                border: '1px solid rgba(200,161,92,0.5)',
                color: '#C8A15C',
                fontFamily: 'var(--mono)',
                fontSize: 11,
                borderRadius: 4,
                cursor: rolling ? 'wait' : 'pointer',
              }}
            >
              <span
                style={{
                  fontSize: 16,
                  display: 'inline-block',
                  transition: 'transform 0.1s',
                  transform: rolling ? 'rotate(45deg)' : 'rotate(0)',
                }}
              >
                {DICE[diceFace]}
              </span>
              {rolling ? '骰中…' : '再来一组'}
            </button>
          </div>

          {loading && (
            <div
              style={{
                padding: '20px',
                color: 'rgba(245,217,217,0.5)',
                fontStyle: 'italic',
                textAlign: 'center',
                fontSize: 12,
              }}
            >
              加载灵光…
            </div>
          )}

          {!loading && sparks.length === 0 && (
            <div
              style={{
                padding: '20px',
                color: 'rgba(245,217,217,0.55)',
                fontStyle: 'italic',
                textAlign: 'center',
                fontSize: 12,
                background: 'rgba(214,69,69,0.05)',
                border: '1px dashed rgba(214,69,69,0.3)',
                borderRadius: 4,
              }}
            >
              暂无灵光候选 — 需先积累足够会议记录并运行 war-room-spark 分析。
            </div>
          )}

          {notice && <p role="status">{notice} · <Link to={ceoPlanningLink()}>查看本周安排</Link></p>}
          {!loading && sparks.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
              {sparks.map((s) => (
                <SparkCard
                  key={s.id}
                  spark={s}
                  onAdopt={async id => {
                    try {
                      await ceoPlanningApi.saveItem('spark:' + id, { state: 'planned' });
                      setNotice('已纳入本周安排');
                    } catch (error) { setNotice(error instanceof Error ? error.message : '保存失败，请重试'); }
                  }}
                  onReplace={() => setSeed((s) => s + 1)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
