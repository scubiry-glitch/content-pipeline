import { EnqueueRunButton } from '../../shared/EnqueueRunButton';
// Situation · 盲区雷达（CEO 房间标志 AI 功能 P5-2）
// App 2 知识库外部议题 × L5 会议议题差集：外部资料沉淀丰富，但你近期会议里没在看的盲区。
// 数据：GET /api/v1/ceo/situation/blindspot-radar（输入变化时由 L4 自动刷新，7 天内最多一次；按钮手动重新扫描）

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RoomAgendaAction, HeroQuestions, EvidenceDetails } from '../_shared/RoomHeroShared';
import { EmptyHint, LoadError, loadErrorText, readRoomJson } from '../_shared/DataState';
import { FindingActions, mutedStyle, useFindingStates } from '../_shared/FindingActions';

interface AssetRef {
  assetId: string;
  title: string;
  date: string;
  sampleFact?: string;
}

interface Finding {
  key?: string;
  kind: string;
  severity: 'high' | 'medium' | 'low';
  text: string;
  topics: string[];
  evidence: AssetRef[];
}

interface BlindspotTopic {
  topic: string;
  kind: 'kb_topic' | 'kb_entity';
  status: 'blindspot' | 'underdiscussed' | 'covered';
  relevance: 'high' | 'medium' | 'low';
  kbDocs: number;
  kbFacts: number;
  latestKbDate: string;
  meetingHits: number;
  l5Hits: number;
  reason: string;
  evidence: AssetRef[];
}

interface RadarData {
  headline: string | null;
  questions: Array<{ q: string; finding: string }>;
  findings: Finding[];
  blindspots: BlindspotTopic[];
  totals: {
    uniqueExternalDocs: number;
    totalExternalFacts: number;
    kbTopicsAnalyzed: number;
    meetingsAnalyzed: number;
    l5TopicsAnalyzed: number;
    highRelevanceBlindspots: number;
    totalBlindspots: number;
    coveredTopics: number;
    latestExternalDate: string | null;
  };
  windowWeeks: number;
  generatedAt: string;
  degraded: boolean;
}

const INK = '#FDF3D4';
const AMBER = '#FFC857';
const RED = '#C46A50';
const TEAL = '#5FA39E';
const MUTED = 'rgba(253,243,212,0.58)';

/** headlineAbove：结论与纳入议程已在房间顶部横条显示（P6.11 图优先），这里不再重复 */
export function BlindspotRadar({ headlineAbove = false }: { headlineAbove?: boolean } = {}) {
  const navigate = useNavigate();
  const [radar, setRadar] = useState<RadarData | null>(null);
  const findingStates = useFindingStates('situation');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    fetch('/api/v1/ceo/situation/blindspot-radar')
      .then(readRoomJson)
      .then((d) => setRadar(d?.radar ?? null))
      .catch((e) => setLoadError(loadErrorText(e)))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerunBtn = <EnqueueRunButton axis="situation-blindspot" endpoint="/api/v1/ceo/situation/blindspot-radar/run" scopeKind="library" metadata={{ force: true }} label="重新扫描" productName="盲区雷达" onCompleted={load} />;

  if (loading && !radar) return <EmptyHint>加载中…</EmptyHint>;
  if (loadError && !radar) return <LoadError what="盲区雷达报告" reason={loadError} onRetry={load} />;
  if (!radar) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <EmptyHint>暂无盲区雷达报告。需要当前工作区的外部资料和近期会议，才能对照哪些议题被忽略。</EmptyHint>
        {rerunBtn}
      </div>
    );
  }

  const goAsset = (id: string) => navigate(`/assets/${id}`);
  const topBlinds = radar.blindspots.slice(0, 8);
  const maxDocs = Math.max(...topBlinds.map((b) => b.kbDocs), 1);

  return (
    <div style={{ color: INK }}>
      {radar.headline && !headlineAbove && (
        <p style={{ fontFamily: 'var(--serif)', fontSize: 21, lineHeight: 1.38, margin: '0 0 16px', fontWeight: 600, color: '#FFF8E4' }}>
          {radar.headline}
        </p>
      )}

      <div className="ceo-hero-actions">
        {radar.headline && !headlineAbove && <RoomAgendaAction slug="situation" generatedAt={radar.generatedAt} />}
        {rerunBtn}
      </div>
      <HeroQuestions questions={radar.questions} />

      <section className="ceo-room-details">
        <h3>外部资料与讨论盲区</h3>
        <div className="ceo-findings-stack">
          {/* 左：三个尖锐问题 + 确定性盲区发现 */}
          <div style={{ minWidth: 0 }}>
            {radar.degraded && (
              <div className="ceo-findings-wide" style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>
                本次问题生成失败，仅展示知识库与会议差集发现。
              </div>
            )}
            {radar.findings.map((f, i) => {
              const bar = f.severity === 'high' ? RED : f.severity === 'medium' ? AMBER : '#6679B5';
              return (
                <div key={f.key ?? i} style={{ borderLeft: `3px solid ${bar}`, padding: '4px 0 4px 12px', marginBottom: 12, ...mutedStyle(Boolean(f.key && findingStates.states.has(f.key))) }}>
                  <div style={{ fontSize: 13, lineHeight: 1.58, color: 'rgba(253,243,212,0.9)' }}>{f.text}</div>
                  <FindingActions findingKey={f.key} state={f.key ? findingStates.states.get(f.key) : undefined} onSet={findingStates.set} color="rgba(253,243,212,0.6)" />
                  {f.evidence.length > 0 && (
                    <EvidenceDetails label={`资料依据（${f.evidence.length} 份资料）`}>
                      {f.evidence.map((e) => (
                        <button
                          key={e.assetId}
                          onClick={() => goAsset(e.assetId)}
                          title={e.sampleFact ? `${e.title}\n事实：${e.sampleFact}` : e.title}
                          style={{
                            border: '1px solid rgba(255,200,87,0.32)',
                            background: 'rgba(255,200,87,0.06)',
                            color: '#FFE7BA',
                            borderRadius: 3,
                            padding: '2px 8px',
                            fontSize: 11.5,
                            cursor: 'pointer',
                            maxWidth: 260,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          📄 {e.title}
                        </button>
                      ))}
                    </EvidenceDetails>
                  )}
                </div>
              );
            })}
          </div>

          {/* 右：外部知识库 × 会议差集清单 */}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>
              比对 {radar.totals.uniqueExternalDocs} 份外部研报 × 近 {radar.windowWeeks} 周 {radar.totals.meetingsAnalyzed} 场会 · 检出 {radar.blindspots.length} 项盲区/偏浅
              {radar.blindspots.length > topBlinds.length && <> · 显示 {topBlinds.length} / 共 {radar.blindspots.length} 项</>}
            </div>
            {topBlinds.map((b) => {
              const accent = b.status === 'blindspot' && b.relevance === 'high' ? RED : b.status === 'blindspot' ? AMBER : TEAL;
              const badge = b.status === 'blindspot'
                ? (b.relevance === 'high' ? '高相关盲区' : '外部盲区')
                : '讨论偏浅';
              return (
                <div key={b.topic} style={{ marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                    <div style={{ fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      <span style={{ color: accent, fontWeight: 600, marginRight: 6, fontSize: 11 }}>{badge}</span>
                      <b>{b.topic}</b>
                    </div>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: MUTED, whiteSpace: 'nowrap' }}>
                      {b.kbDocs} 份研报 · {b.meetingHits} 场会
                    </span>
                  </div>
                  <div style={{ height: 5, background: 'rgba(253,243,212,0.1)', borderRadius: 3, margin: '4px 0' }}>
                    <div style={{ width: `${(b.kbDocs / maxDocs) * 100}%`, height: '100%', background: accent, borderRadius: 3 }} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 11, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {b.reason}
                    </span>
                    {b.evidence[0] && (
                      <button
                        onClick={() => goAsset(b.evidence[0].assetId)}
                        title={b.evidence[0].title}
                        style={{ border: 'none', background: 'transparent', color: AMBER, fontSize: 11, cursor: 'pointer', whiteSpace: 'nowrap', padding: 0 }}
                      >
                        看研报 →
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, gap: 8 }}>
              <span style={{ fontSize: 11, color: MUTED }}>
                {new Date(radar.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 扫描 · 差集由模型语义核对
              </span>

            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
