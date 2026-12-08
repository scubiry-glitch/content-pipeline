// Situation · 盲区雷达（CEO 房间标志 AI 功能 P5-2）
// App 2 知识库外部议题 × L5 会议议题差集：外部资料沉淀丰富，但你近期会议里没在看的盲区。
// 数据：GET /api/v1/ceo/situation/blindspot-radar（每周自动刷新；按钮手动重新扫描）

import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RoomAgendaAction, HeroQuestions, EvidenceDetails } from '../_shared/RoomHeroShared';
import { EmptyHint } from '../_shared/DataState';

interface AssetRef {
  assetId: string;
  title: string;
  date: string;
  sampleFact?: string;
}

interface Finding {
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

export function BlindspotRadar() {
  const navigate = useNavigate();
  const [radar, setRadar] = useState<RadarData | null>(null);
  const [loading, setLoading] = useState(true);
  const [queued, setQueued] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    fetch('/api/v1/ceo/situation/blindspot-radar')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setRadar(d?.radar ?? null))
      .catch(() => setRadar(null))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const rerun = async () => {
    setQueued(true);
    try {
      await fetch('/api/v1/ceo/situation/blindspot-radar/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      window.setTimeout(() => { load(); setQueued(false); }, 45_000);
    } catch {
      setQueued(false);
    }
  };

  const rerunBtn = (
    <button
      onClick={rerun}
      disabled={queued}
      style={{
        border: `1px solid rgba(255,200,87,0.55)`,
        background: 'rgba(255,200,87,0.08)',
        color: AMBER,
        padding: '5px 12px',
        borderRadius: 3,
        fontSize: 12,
        cursor: queued ? 'default' : 'pointer',
        opacity: queued ? 0.6 : 1,
      }}
    >
      {queued ? '扫描中，约 30 秒…' : '重新扫描'}
    </button>
  );

  if (loading && !radar) return <EmptyHint>加载中…</EmptyHint>;
  if (!radar) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <EmptyHint>还没有扫描过外部盲区。每周会自动跑一次，也可以现在手动扫描。</EmptyHint>
        {rerunBtn}
      </div>
    );
  }

  const goAsset = (id: string) => navigate(`/assets/${id}`);
  const topBlinds = radar.blindspots.slice(0, 8);
  const maxDocs = Math.max(...topBlinds.map((b) => b.kbDocs), 1);

  return (
    <div style={{ color: INK }}>
      {radar.headline && (
        <p style={{ fontFamily: 'var(--serif)', fontSize: 21, lineHeight: 1.38, margin: '0 0 16px', fontWeight: 600, color: '#FFF8E4' }}>
          {radar.headline}
        </p>
      )}

      <div className="ceo-hero-actions">
        {radar.headline && <RoomAgendaAction slug="situation" generatedAt={radar.generatedAt} />}
        {rerunBtn}
      </div>
      <HeroQuestions questions={radar.questions} />

      <details className="ceo-room-details">
        <summary>外部资料与讨论盲区</summary>
        <div className="ceo-findings-grid">
          {/* 左：三个尖锐问题 + 确定性盲区发现 */}
          <div style={{ minWidth: 0 }}>
            {radar.degraded && (
              <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>
                本次问题生成失败，仅展示知识库与会议差集发现。
              </div>
            )}
            {radar.findings.map((f, i) => {
              const bar = f.severity === 'high' ? RED : f.severity === 'medium' ? AMBER : '#6679B5';
              return (
                <div key={i} style={{ borderLeft: `3px solid ${bar}`, padding: '4px 0 4px 12px', marginBottom: 12 }}>
                  <div style={{ fontSize: 13, lineHeight: 1.58, color: 'rgba(253,243,212,0.9)' }}>{f.text}</div>
                  {f.evidence.length > 0 && (
                    <EvidenceDetails label={`查看依据（${f.evidence.length} 份资料）`}>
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
      </details>
    </div>
  );
}
