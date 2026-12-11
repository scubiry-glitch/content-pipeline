// VariantEditorial — A 视图 · 文档精读
// 原型来源：/tmp/mn-proto/variant-a.jsx VariantEditorial

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { meetingNotesApi, type ParticipantReviewCandidate } from '../../api/meetingNotes';
import { TopicBriefsView } from '../../apps/meeting/topics/TopicBriefsView';
import { MEETING, EXPERTS, ANALYSIS, P as defaultP } from './_fixtures';
import type { Participant } from './_fixtures';
import { Icon, Avatar, Chip, Dot, MonoMeta, SectionLabel, StatTile, MockBadge, momentToText } from './_atoms';
import { useForceMock } from './_mockToggle';
import { makeLaneResolver, makeMeetingParticipantLookup } from './_participantRefs';
import { partitionConsensus, type ResolvePositionOwner } from './_consensusAttribution';
import { SingleAttributionSection, UnverifiedAttributionSection } from './SingleAttributionSection';
import { adaptApiAnalysis, tensionPartyIds, normalizeTensionMoments, presentationText } from './_apiAdapters';
import { TensionSourceEvidence } from './TensionSourceEvidence';
import { useMeetingShellTitle, useMeetingDetail, useMeetingHealth } from './MeetingDetailShell';
import { ParticipantMergeModal } from './ParticipantMergeModal';
import { useIsMobile } from '../../shared/useIsMobile';

type ReviewEntry = {
  participantId: string; canLearnAlias?: boolean; sourceVersion?: string; sourceObservation?: boolean;
  reviewed: boolean; rejected: boolean; canonicalName: string | null; candidates: ParticipantReviewCandidate[];
};

type PFn = (id: string) => Participant;

// ── Section header helper ──
function sectionHeader(num: string, title: string, sub: string) {
  return (
    <header style={{ marginBottom: 28, maxWidth: 720 }}>
      <div style={{
        fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--ink-4)', letterSpacing: '0.14em',
        textTransform: 'uppercase',
      }}>§ {num}</div>
      <h2 style={{
        fontFamily: 'var(--serif)', fontWeight: 500,
        fontSize: 'clamp(20px, 4vw, 30px)', letterSpacing: '-0.01em',
        margin: '6px 0 10px',
      }}>{title}</h2>
      <p style={{ fontSize: 14, color: 'var(--ink-2)', lineHeight: 1.55, margin: 0, maxWidth: 620 }}>{sub}</p>
    </header>
  );
}

// ── SecMinutes 金字塔 4 层 ──
// 1) TL;DR 横幅(serif 大字, accent 边框)
// 2) Metrics 数字带(5 个 StatTile, 含 necessity 徽章)
// 3) SCQA 叙事卡(situation→complication→question→answer 四段)
// 4) 既有 决议 / 行动项 / 风险(证据层)
function SecMinutes({ a, P = defaultP }: { a: typeof ANALYSIS; P?: PFn }) {
  const isMobile = useIsMobile();
  const summary: any = a.summary ?? {};
  const tldr = presentationText(summary.tldr) || null;
  const scqa = summary.scqa && typeof summary.scqa === 'object' ? summary.scqa : null;
  const metrics = summary.metrics && typeof summary.metrics === 'object' ? summary.metrics : null;

  // 必要性 verdict 徽章配色
  const verdictTone: Record<string, 'accent' | 'amber' | 'ghost'> = {
    needed: 'accent',
    partial: 'amber',
    async_ok: 'ghost',
  };
  const verdictLabel: Record<string, string> = {
    needed: '本次必要',
    partial: '部分必要',
    async_ok: '可异步处理',
  };
  const v = metrics?.necessityVerdict;
  const verdictChip = v && v in verdictLabel ? (
    <Chip tone={verdictTone[v] ?? 'ghost'}>{verdictLabel[v]}</Chip>
  ) : null;

  return (
    <section>
      {sectionHeader('01', '常规会议纪要', '以事实与行动为主干的标准纪要，保留决议链条。')}

      {/* ── L1 · TL;DR 横幅 ── */}
      {tldr && (
        <div style={{
          background: 'var(--paper-2)', border: '1px solid var(--line-2)',
          borderLeft: '3px solid var(--accent)',
          padding: '20px 26px', borderRadius: 4, maxWidth: 760, marginBottom: 22,
        }}>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-3)', letterSpacing: 0.3 }}>TL;DR</div>
          <p style={{
            fontFamily: 'var(--serif)', fontSize: 24, lineHeight: 1.4, fontWeight: 500,
            letterSpacing: '-0.005em', margin: '8px 0 0', color: 'var(--ink)',
          }}>{tldr}</p>
        </div>
      )}

      {/* ── L2 · Metrics 数字带 ── */}
      {metrics && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, maxWidth: 760, marginBottom: 26 }}>
          <StatTile label="议题" value={metrics.topicsCount ?? 0} />
          <StatTile label="议定" value={metrics.decisionsCount ?? 0} tone="accent" />
          <StatTile label="未决" value={metrics.openQuestionsCount ?? 0} tone="amber" />
          {(metrics.chronicCount ?? 0) > 0 && (
            <StatTile label="长期未决" value={metrics.chronicCount} tone="teal" sub="反复出现" />
          )}
          {verdictChip && (
            <div style={{
              display: 'flex', alignItems: 'center', padding: '0 4px',
              fontSize: 11, color: 'var(--ink-3)',
            }}>
              <span style={{ marginRight: 8, fontFamily: 'var(--mono)', letterSpacing: 0.3 }}>必要性</span>
              {verdictChip}
            </div>
          )}
        </div>
      )}

      {/* ── L3 · SCQA 叙事 ── */}
      {scqa && (
        <div style={{
          display: 'grid',
          gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
          gap: 14,
          maxWidth: 760, marginBottom: 32,
        }}>
          {[
            { key: 'situation',    label: '背景', body: scqa.situation,    transition: '' },
            { key: 'complication', label: '冲突', body: scqa.complication, transition: '于是 ——' },
            { key: 'question',     label: '问题', body: scqa.question,     transition: '因此 ——' },
            { key: 'answer',       label: '答案', body: scqa.answer,       transition: '本次回答 ——' },
          ].map((seg) => (
            <div key={seg.key} style={{
              padding: '14px 16px', background: 'var(--paper-2)',
              border: '1px solid var(--line-2)', borderRadius: 4,
            }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
                <MonoMeta>{seg.label.toUpperCase()}</MonoMeta>
                {seg.transition && (
                  <span style={{
                    fontFamily: 'var(--serif)', fontStyle: 'italic',
                    fontSize: 11.5, color: 'var(--ink-3)',
                  }}>{seg.transition}</span>
                )}
              </div>
              <div style={{
                fontFamily: 'var(--serif)', fontSize: 14, lineHeight: 1.6, color: 'var(--ink)',
              }}>{presentationText(seg.body)}</div>
            </div>
          ))}
        </div>
      )}

      {/* ── L4 · 既有决议（证据层）── */}
      <div style={{
        background: 'var(--paper-2)', border: '1px solid var(--line-2)',
        borderLeft: '2px solid var(--accent)',
        padding: '18px 22px', borderRadius: 4, maxWidth: 760, marginBottom: 28,
      }}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-3)', letterSpacing: 0.3 }}>DECISION</div>
        <p style={{
          fontFamily: 'var(--serif)', fontSize: 18, lineHeight: 1.55, margin: '6px 0 0',
          color: 'var(--ink)',
        }}>{presentationText(summary.decision)}</p>
      </div>

      <h3 style={{ fontFamily: 'var(--serif)', fontWeight: 600, fontSize: 16, margin: '0 0 14px' }}>Action Items</h3>
      <div style={{ display: 'flex', flexDirection: 'column', maxWidth: 760 }}>
        {(summary.actionItems ?? []).map((it: any) => (
          <div key={it.id} style={{
            display: 'grid',
            // mobile: 第一行 ID + 负责人，第二行 what 跨满，第三行 due 右对齐 — 不再压缩到 109px 内列
            gridTemplateColumns: isMobile ? '42px 1fr auto' : '42px 100px 1fr 92px',
            gridTemplateRows: isMobile ? 'auto auto' : 'auto',
            alignItems: 'center',
            padding: isMobile ? '12px 0' : '14px 0',
            borderTop: '1px solid var(--line-2)',
            gap: isMobile ? '4px 10px' : 16,
          }}>
            <MonoMeta>{it.id}</MonoMeta>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Avatar p={P(it.who)} size={22} />
              <span style={{ fontSize: 13 }}>{P(it.who).name}</span>
            </div>
            {isMobile && <MonoMeta style={{ textAlign: 'right' }}>{presentationText(it.due)}</MonoMeta>}
            <div style={{
              fontSize: 14, lineHeight: 1.5, color: 'var(--ink)',
              ...(isMobile ? { gridColumn: '1 / -1' } : {}),
            }}>{presentationText(it.what)}</div>
            {!isMobile && <MonoMeta style={{ textAlign: 'right' }}>{presentationText(it.due)}</MonoMeta>}
          </div>
        ))}
        <div style={{ height: 1, background: 'var(--line-2)' }} />
      </div>

      <h3 style={{ fontFamily: 'var(--serif)', fontWeight: 600, fontSize: 16, margin: '32px 0 14px' }}>Open Risks</h3>
      <ul style={{ margin: 0, paddingLeft: 18, maxWidth: 760, color: 'var(--ink)', fontSize: 14, lineHeight: 1.75 }}>
        {(summary.risks ?? []).map((r: unknown, i: number) => <li key={i}>{presentationText(r)}</li>)}
      </ul>
    </section>
  );
}

// ── TensionArrow ──
function TensionArrow({ intensity }: { intensity: number }) {
  const segs = 12;
  const filled = Math.round(intensity * segs);
  return (
    <div style={{ display: 'flex', gap: 2, alignItems: 'center', padding: '0 6px' }}>
      {Array.from({ length: segs }).map((_, i) => (
        <div key={i} style={{
          width: 5, height: 2 + Math.abs(i - segs / 2) * 0.5,
          background: i < filled ? 'var(--accent)' : 'var(--line)',
          borderRadius: 1,
        }} />
      ))}
    </div>
  );
}

// ── SecTension ──
function SecTension({ a, isMock, P = defaultP }: { a: typeof ANALYSIS; isMock?: boolean; P?: PFn }) {
  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
        {sectionHeader('02', '张力', '不是冲突 —— 是未解的推拉。每一条张力附带触发点、强度与未化解的残留。')}
        {isMock && <MockBadge style={{ marginTop: 6, flexShrink: 0 }} />}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 760 }}>
        {(a.tension ?? []).map((t) => {
          const between = t.between ?? [];
          const a1 = between.length > 0 ? P(between[0]) : null;
          const a2 = between.length > 1 ? P(between[1]) : null;
          return (
            <article key={t.id} style={{
              border: '1px solid var(--line-2)', borderRadius: 6, padding: '20px 22px',
              background: 'var(--paper-2)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {a1 && <><Avatar p={a1} size={26} /><span style={{ fontSize: 13, color: 'var(--ink-2)' }}>{a1.name}</span></>}
                  <TensionArrow intensity={t.intensity} />
                  {a2 && <><span style={{ fontSize: 13, color: 'var(--ink-2)' }}>{a2.name}</span><Avatar p={a2} size={26} /></>}
                </div>
                <MonoMeta>强度 {(t.intensity * 100).toFixed(0)}</MonoMeta>
              </div>
              <div style={{ fontFamily: 'var(--serif)', fontWeight: 600, fontSize: 17, letterSpacing: '-0.005em' }}>
                {presentationText(t.topic)}
              </div>
              {t.sourceReview ? <TensionSourceEvidence review={t.sourceReview} original={t.summary} /> : <>
              <p style={{ fontSize: 14, color: 'var(--ink-2)', lineHeight: 1.65, marginTop: 8 }}>{presentationText(t.summary)}</p>
              {(t.moments ?? []).length > 0 && (
                <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {(t.moments ?? []).map((m, i) => (
                    <div key={i} style={{
                      fontFamily: 'var(--serif)', fontStyle: 'italic', fontSize: 14,
                      color: 'var(--ink-2)', paddingLeft: 14, borderLeft: '2px solid var(--accent-soft)',
                    }}>{momentToText(m)}</div>
                  ))}
                </div>
              )}
              </>}
            </article>
          );
        })}
      </div>
    </section>
  );
}

// ── SecNewCognition ──
function SecNewCognition({ a, P = defaultP }: { a: typeof ANALYSIS; P?: PFn }) {
  const isMobile = useIsMobile();
  return (
    <section>
      {sectionHeader('03', '新认知', '会议前后，谁的信念被更新？谁被什么触发？')}
      <div style={{ display: 'flex', flexDirection: 'column', maxWidth: 800 }}>
        {(a.newCognition ?? []).map((n, idx) => {
          const p = P(n.who);
          return (
            <div key={n.id} style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : '80px 1fr',
              gap: isMobile ? 14 : 24,
              padding: isMobile ? '20px 0' : '28px 0',
              borderTop: idx === 0 ? 'none' : '1px solid var(--line-2)',
            }}>
              <div style={{ display: isMobile ? 'flex' : 'block', alignItems: 'center', gap: isMobile ? 10 : 0 }}>
                <Avatar p={p} size={isMobile ? 32 : 48} radius={isMobile ? 6 : 8} />
                <div>
                  <div style={{ fontSize: 12, fontWeight: 500, marginTop: isMobile ? 0 : 8 }}>{p.name}</div>
                  <div style={{ fontSize: 10.5, color: 'var(--ink-3)', marginTop: 2 }}>{p.role}</div>
                </div>
              </div>
              <div>
                {/* mobile: BEFORE → arrow → AFTER 改为竖向堆叠（保留全部信息，箭头变成横向分隔） */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr' : '1fr auto 1fr',
                  gridAutoFlow: isMobile ? 'row' : 'column',
                  gap: isMobile ? 8 : 14,
                  alignItems: 'stretch',
                }}>
                  <div style={{
                    background: 'var(--paper-2)', border: '1px solid var(--line-2)',
                    padding: '12px 14px', borderRadius: 4,
                  }}>
                    <MonoMeta>BEFORE</MonoMeta>
                    <div style={{ fontFamily: 'var(--serif)', fontSize: 15, marginTop: 4, lineHeight: 1.5, color: 'var(--ink-2)' }}>{presentationText(n.before)}</div>
                  </div>
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--accent)',
                    ...(isMobile ? { transform: 'rotate(90deg)', height: 18 } : {}),
                  }}>
                    <Icon name="arrow" size={22} stroke={1.3} />
                  </div>
                  <div style={{
                    background: 'var(--accent-soft)', border: '1px solid oklch(0.85 0.07 40)',
                    padding: '12px 14px', borderRadius: 4,
                  }}>
                    <MonoMeta style={{ color: 'oklch(0.4 0.1 40)' }}>AFTER</MonoMeta>
                    <div style={{ fontFamily: 'var(--serif)', fontSize: 15, marginTop: 4, lineHeight: 1.5, color: 'oklch(0.28 0.08 40)' }}>{presentationText(n.after)}</div>
                  </div>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginTop: 12, display: 'flex', gap: 6, alignItems: 'baseline' }}>
                  <span style={{ color: 'var(--ink-4)' }}>触发</span>
                  <span>{presentationText(n.trigger)}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ── SecFocusMap ──
function SecFocusMap({ a, P = defaultP }: { a: typeof ANALYSIS; P?: PFn }) {
  const isMobile = useIsMobile();
  const maxR = Math.max(1, ...(a.focusMap ?? []).map((x) => x.returnsTo));
  return (
    <section>
      {sectionHeader('04', '各自关注点', '每人反复回到的主题 · 圆点尺寸为回归次数。')}
      <div style={{
        display: 'grid',
        gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
        gap: 20, maxWidth: 820,
      }}>
        {(a.focusMap ?? []).map((f) => {
          const p = P(f.who);
          return (
            <div key={f.who} style={{
              border: '1px solid var(--line-2)', borderRadius: 6, padding: '16px 18px', background: 'var(--paper-2)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Avatar p={p} size={32} />
                <div>
                  <div style={{ fontSize: 13, fontWeight: 500 }}>{p.name}</div>
                  <div style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>{p.role}</div>
                </div>
                <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
                  <Dot color="var(--amber)" size={8 + (f.returnsTo / maxR) * 8} />
                  <MonoMeta>×{f.returnsTo}</MonoMeta>
                </div>
              </div>
              <div style={{ marginTop: 14, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {(f.themes ?? []).map((t, i) => <Chip key={i} tone="amber">{presentationText(t)}</Chip>)}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ── SecConsensus ──
function SecConsensus({ a, P, resolve }: { a: typeof ANALYSIS; P: PFn; resolve: ResolvePositionOwner }) {
  const isMobile = useIsMobile();
  const { agreements: cons, divergences: divs, singleAttribution, unverifiedAttribution } = partitionConsensus(a.consensus ?? [], resolve);
  return (
    <section>
      {sectionHeader('05', '共识与分歧', '已对齐的默认共识 vs 仍在分岔的判断。')}
      <div style={{
        display: 'grid',
        gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
        gap: isMobile ? 18 : 24, maxWidth: 820, marginTop: 4,
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <Icon name="check" size={16} style={{ color: 'var(--accent)' }} />
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>共识 · Consensus</span>
            <MonoMeta>{cons.length}</MonoMeta>
          </div>
          {cons.map((c) => (
            <div key={c.id} style={{
              padding: '12px 14px', background: 'var(--accent-soft)',
              border: '1px solid oklch(0.87 0.06 40)', borderRadius: 4, marginBottom: 10,
            }}>
              <div style={{ fontFamily: 'var(--serif)', fontSize: 14.5, lineHeight: 1.55, color: 'oklch(0.28 0.08 40)' }}>
                {presentationText(c.text)}
              </div>
              <div style={{ display: 'flex', gap: 4, marginTop: 10 }}>
                {c.supportedBy.map((id) => (
                  <Avatar key={id} p={P(id)} size={20} radius={4} />
                ))}
              </div>
            </div>
          ))}
        </div>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <Icon name="git" size={16} style={{ color: 'var(--teal)' }} />
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>分歧 · Divergence</span>
            <MonoMeta>{divs.length}</MonoMeta>
          </div>
          {divs.map((d) => (
            <div key={d.id} style={{
              padding: '12px 14px', background: 'var(--paper-2)',
              border: '1px solid var(--line-2)', borderRadius: 4, marginBottom: 10,
            }}>
              <div style={{ fontFamily: 'var(--serif)', fontSize: 14.5, lineHeight: 1.45, color: 'var(--ink)', marginBottom: 10 }}>
                {presentationText(d.text)}
              </div>
              {(d.sides ?? []).map((s, i) => (
                <div key={i} style={{
                  display: 'grid', gridTemplateColumns: '80px 1fr auto', gap: 10, alignItems: 'center',
                  padding: '8px 10px', marginTop: i === 0 ? 0 : 4,
                  background: i === 0 ? 'var(--teal-soft)' : 'oklch(0.95 0.02 200)',
                  borderRadius: 3, fontSize: 12.5,
                }}>
                  <span style={{ fontWeight: 600, color: 'oklch(0.3 0.08 200)' }}>{presentationText(s.stance)}</span>
                  <span style={{ color: 'var(--ink-2)' }}>{presentationText(s.reason)}</span>
                  <div style={{ display: 'flex', gap: 3 }}>
                    {s.by.map((id) => <Avatar key={id} p={P(id)} size={18} radius={3} />)}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
        <SingleAttributionSection items={singleAttribution} person={P} />
        <UnverifiedAttributionSection items={unverifiedAttribution} person={P} resolve={resolve} />
      </div>
    </section>
  );
}

// ── SecCrossView ──
function SecCrossView({ a, P = defaultP }: { a: typeof ANALYSIS; P?: PFn }) {
  const stanceTone: Record<string, 'accent' | 'teal' | 'amber' | 'ghost'> = {
    support: 'accent', oppose: 'teal', partial: 'amber', neutral: 'ghost',
  };
  const stanceLabel: Record<string, string> = {
    support: '附议', oppose: '反对', partial: '部分认同', neutral: '中性',
  };
  return (
    <section>
      {sectionHeader('06', '观点对位 · Cross-view', '对一条关键主张，其他人如何回应？')}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 30, maxWidth: 800 }}>
        {(a.crossView ?? []).map((v) => {
          const claimer = P(v.claimBy);
          return (
            <article key={v.id}>
              <div style={{
                background: 'var(--paper-2)', border: '1px solid var(--line-2)',
                borderLeft: '2px solid var(--accent)', padding: '16px 20px', borderRadius: 4,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                  <Avatar p={claimer} size={24} />
                  <span style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>{claimer.name} 主张</span>
                </div>
                <div style={{ fontFamily: 'var(--serif)', fontSize: 19, lineHeight: 1.45, fontWeight: 500 }}>
                  {presentationText(v.claim)}
                </div>
              </div>
              <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column' }}>
                {(v.responses ?? []).map((r, i) => {
                  const rp = P(r.who);
                  return (
                    <div key={i} style={{
                      display: 'grid', gridTemplateColumns: '110px 72px 1fr', gap: 16, alignItems: 'center',
                      padding: '12px 0', borderTop: '1px solid var(--line-2)',
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Avatar p={rp} size={22} />
                        <span style={{ fontSize: 12.5 }}>{rp.name}</span>
                      </div>
                      <Chip tone={stanceTone[r.stance]}>{stanceLabel[r.stance]}</Chip>
                      <div style={{ fontSize: 13.5, lineHeight: 1.55, fontFamily: 'var(--serif)', color: 'var(--ink-2)' }}>{presentationText(r.text)}</div>
                    </div>
                  );
                })}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

// ── API meeting metadata ──
// 后端透传 assets.metadata.participants 的全部字段（含 id/initials/tone/speakingPct），
// 这样 P() 解析人物时可以优先用 API ID（如 'p1'），不会回落到 mock 的陈汀/沈岚。
interface ApiParticipant {
  id?: string;
  name: string;
  role?: string;
  initials?: string;
  tone?: string;
  speakingPct?: number;
}
interface ApiMeetingMeta {
  title: string | null;
  date: string | null;
  participants: ApiParticipant[];
}

// ── VariantEditorial ──
export function VariantEditorial() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const forceMock = useForceMock();
  const isMobile = useIsMobile();
  const defaultDim = forceMock ? 'minutes' : 'topics';
  const explicitDim = searchParams.get('dim');
  const [dim, setDimState] = useState(explicitDim || defaultDim);
  const userPickedDimRef = useRef(Boolean(explicitDim));
  const autoFallbackDoneRef = useRef(false);
  const setDim = (next: string) => {
    userPickedDimRef.current = true;
    setDimState(next);
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      if (next === defaultDim) p.delete('dim');
      else p.set('dim', next);
      return p;
    }, { replace: true });
  };
  useEffect(() => {
    const qDim = searchParams.get('dim');
    if (qDim && qDim !== dim) {
      userPickedDimRef.current = true;
      setDimState(qDim);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);
  const fallbackTopicsToMinutes = useCallback(() => {
    if (explicitDim || userPickedDimRef.current || autoFallbackDoneRef.current) return;
    autoFallbackDoneRef.current = true;
    setDimState('minutes');
  }, [explicitDim]);
  const [detailAnalysis, setA] = useState<typeof ANALYSIS>(ANALYSIS);
  const [axisTensions, setAxisTensions] = useState<{ id: string; cards: typeof ANALYSIS.tension } | null>(null);
  const a = !forceMock && id && axisTensions?.id === id
    ? { ...detailAnalysis, tension: axisTensions.cards } : detailAnalysis;
  // 默认与 forceMock 同步：API 模式下初值为 false，避免在 API 加载完成前误把 fixture 标成 mock 数据回填到 UI
  const usingMock = forceMock;
  const [apiMeta, setApiMeta] = useState<ApiMeetingMeta | null>(null);
  // 会议级 person-id(UUID) → 姓名，供 P() 补种（张力/共识里的人物 UUID 才解析得出「说话人N」）
  const [personNames, setPersonNames] = useState<Record<string, string>>({});
  const [apiState, setApiState] = useState<'loading' | 'ok' | 'error' | 'skipped'>('skipped');
  const [mergeFor, setMergeFor] = useState<{
    id: string;
    name: string;
    participantId?: string;
    canLearnAlias?: boolean;
    sourceVersion?: string;
    candidates?: ParticipantReviewCandidate[];
  } | null>(null);
  // 参会人 → 花名册审核状态（key = participant.name）
  const [partReview, setPartReview] = useState<Record<string, ReviewEntry>>({});
  const [reviewLoaded, setReviewLoaded] = useState(false);
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setReviewLoaded(false);
    meetingNotesApi.getParticipantsReview(id)
      .then((r) => {
        if (cancelled) return;
        const m: Record<string, ReviewEntry> = {};
        (r.items ?? []).forEach((it) => {
          m[it.rawLabel] = {
            participantId: it.participantId,
            canLearnAlias: it.canLearnAlias, sourceVersion: it.sourceVersion,
            reviewed: it.status === 'confirmed', rejected: it.status === 'rejected', sourceObservation: it.sourceObservation,
            canonicalName: it.confirmedPerson?.canonicalName ?? null,
            candidates: it.candidates ?? [],
          };
        });
        setPartReview(m);
        setReviewLoaded(true);
      })
      .catch(() => { if (!cancelled) setReviewLoaded(true); });
    return () => { cancelled = true; };
  }, [id]);
  const listedNames = new Set(apiMeta?.participants.map(p => p.name));
  const extraLabels = Object.entries(partReview).filter(([label, entry]) => entry.sourceObservation && !entry.rejected &&
    !listedNames.has(label) && !(entry.canonicalName && listedNames.has(entry.canonicalName)));
  const shellTitle = useMeetingShellTitle();
  const displayTitle = shellTitle || apiMeta?.title || (forceMock ? MEETING.title : '会议');
  // 花名册制定后：把展示的原始参会人标签替换成花名册规范名(已审核真人)
  // Shell 已经统一拉了 detail —— 这里直接消费，避免重复 fetch（dev 下 StrictMode + 4 处 fetch 共 8 次）
  const { detail: shellDetail, state: shellDetailState } = useMeetingDetail();

  // 同步 Shell 的 detail 到本组件 state
  useEffect(() => {
    if (forceMock) {
      setA(ANALYSIS);
      setApiMeta(null);
      setApiState('skipped');
      return;
    }
    if (shellDetailState === 'loading') { setApiState('loading'); return; }
    if (shellDetailState === 'skipped') { setApiState('skipped'); return; }
    if (shellDetailState === 'error' || !shellDetail?.analysis) { setApiState('error'); return; }
    setA(adaptApiAnalysis(shellDetail.analysis));
    setApiMeta({
      title: shellDetail.analysis.title ?? null,
      date: shellDetail.analysis.date ?? null,
      participants: Array.isArray(shellDetail.analysis.participants) ? shellDetail.analysis.participants : [],
    });
    if (shellDetail.shared === true) {
      const sharedTopics = shellDetail.presentation?.topics;
      const hasSharedTopics = !shellDetail.presentation?.topicError
        && Array.isArray(sharedTopics?.topics)
        && sharedTopics.topics.length > 0;
      if (!hasSharedTopics) fallbackTopicsToMinutes();
    }
    setApiState('ok');
  }, [forceMock, shellDetail, shellDetailState, fallbackTopicsToMinutes]);

  // Phase 15.15 · C.1 · tension probe（独立 endpoint，与 Shell 抓的 detail 互不重叠）
  useEffect(() => {
    if (forceMock || !id) return;
    let active = true;
    meetingNotesApi.getMeetingTensions(id)
      .then((data) => {
        if (active && data?.items?.length) {
          setAxisTensions({ id, cards: data.items.map((t) => ({
            id: t.tension_key,
            between: tensionPartyIds(t),
            sourceReview: t.source_review,
            topic: t.topic,
            intensity: t.intensity,
            summary: t.summary ?? '',
            moments: normalizeTensionMoments(t.display_moments ?? t.moments),
          })) });
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [id, forceMock]);

  // 会议级 person-id → 姓名 解析 map（张力/共识里的人物 UUID）
  useEffect(() => {
    if (forceMock || !id) return;
    meetingNotesApi.getMeetingPersonNames(id)
      .then((data) => { if (data?.map) setPersonNames(data.map); })
      .catch(() => {});
  }, [id, forceMock]);

  const P = useMemo<PFn>(() => forceMock ? defaultP :
    makeMeetingParticipantLookup(apiMeta?.participants ?? [], { ...personNames, ...shellDetail?.analysis?.personNames },
      { ...partReview, ...shellDetail?.analysis?.participantReview }),
    [forceMock, apiMeta, personNames, partReview, shellDetail]);
  const resolvePositionOwner = useMemo(() => makeLaneResolver(forceMock ? [] : apiMeta?.participants ?? [],
    { ...personNames, ...shellDetail?.analysis?.personNames },
    { ...partReview, ...shellDetail?.analysis?.participantReview }),
    [forceMock, apiMeta, personNames, partReview, shellDetail]);

  const navItems = [
    { id: 'topics',        label: '〇、议题脉络',   num: '00' },
    { id: 'minutes',       label: '一、常规纪要',   num: '01' },
    { id: 'tension',       label: '二、张力',        num: '02' },
    { id: 'new_cognition', label: '三、新认知',      num: '03' },
    { id: 'focus_map',     label: '四、各自关注点',  num: '04' },
    { id: 'consensus',     label: '五、共识与分歧',  num: '05' },
    { id: 'cross_view',    label: '六、观点对位',    num: '06' },
  ];

  // 严格 API 模式：loading / error / skipped(非 UUID id) 都不渲染 fixture，避免误把 mock 当真实数据
  if (!forceMock && (apiState === 'loading' || shellDetailState === 'loading' || (id && shellDetailState === 'ok' && shellDetail?.analysis?.meetingId !== id))) {
    return (
      <div style={{
        width: '100%', height: '100%', background: 'var(--paper)',
        color: 'var(--ink-3)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: 'var(--sans)', fontSize: 13,
      }}>加载中…</div>
    );
  }
  if (!forceMock && (apiState === 'error' || apiState === 'skipped')) {
    return (
      <div style={{
        width: '100%', height: '100%', background: 'var(--paper)',
        color: 'var(--ink-3)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: 'var(--sans)', fontSize: 13, padding: 24, textAlign: 'center',
      }}>
        {apiState === 'error'
          ? 'API 请求失败 · 请检查后端服务（已禁用 mock 兜底）'
          : '该会议不存在或 id 不是 UUID（API 模式下不再回退到 fixture）'}
      </div>
    );
  }

  return (
    <div style={{
      width: '100%', height: '100%', background: 'var(--paper)',
      color: 'var(--ink)', overflow: 'hidden',
      display: 'flex', flexDirection: isMobile ? 'column' : 'row',
      fontFamily: 'var(--sans)',
    }}>
      {/* ── Left rail (desktop) / Top metadata strip (mobile) ── */}
      <aside style={{
        width: isMobile ? '100%' : 260,
        flexShrink: 0,
        padding: isMobile ? '14px 16px 10px' : '32px 24px 24px 32px',
        borderRight: isMobile ? 'none' : '1px solid var(--line-2)',
        borderBottom: isMobile ? '1px solid var(--line-2)' : 'none',
        display: 'flex', flexDirection: 'column', gap: isMobile ? 12 : 28,
        overflowY: isMobile ? 'visible' : 'auto',
      }}>
        {/* Mobile: horizontal section nav pills */}
        {isMobile ? (
          <div style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
            <nav style={{ display: 'flex', gap: 4, paddingBottom: 2, width: 'max-content' }}>
              {navItems.map((n) => {
                const active = n.id === dim;
                return (
                  <button key={n.id} onClick={() => setDim(n.id)} style={{
                    padding: '5px 10px', borderRadius: 99, border: 0, cursor: 'pointer',
                    background: active ? 'var(--ink)' : 'var(--paper-2)',
                    color: active ? 'var(--paper)' : 'var(--ink-2)',
                    fontFamily: 'var(--sans)', fontSize: 12, fontWeight: active ? 600 : 450,
                    whiteSpace: 'nowrap',
                  }}>
                    {n.label}
                  </button>
                );
              })}
            </nav>
          </div>
        ) : (
          <>
            <div>
              <SectionLabel>Meeting · 会议</SectionLabel>
              {(id || forceMock) && (
                <div style={{
                  fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-4)',
                  marginTop: 10, letterSpacing: 0.3,
                }}>{id ?? MEETING.id}</div>
              )}
              <div style={{
                fontFamily: 'var(--serif)', fontSize: 20, lineHeight: 1.25, fontWeight: 500,
                color: 'var(--ink)', marginTop: 8, letterSpacing: '-0.005em',
              }}>
                {displayTitle}
              </div>
              <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 12, lineHeight: 1.7 }}>
                {usingMock ? `${MEETING.date} · ${MEETING.duration}` : apiMeta?.date?.slice(0, 10) || '会议日期待确认'}
                {usingMock && <><br />{MEETING.room}</>}
              </div>
              {usingMock && <MockBadge style={{ marginTop: 8 }} />}
            </div>

            <div>
              <SectionLabel>Contents</SectionLabel>
              <nav style={{ marginTop: 12, display: 'flex', flexDirection: 'column' }}>
                {navItems.map((n) => {
                  const active = n.id === dim;
                  return (
                    <button key={n.id} onClick={() => setDim(n.id)} style={{
                      textAlign: 'left', padding: '9px 10px', border: 0, background: 'transparent',
                      cursor: 'pointer', borderRadius: 6, marginLeft: -10,
                      display: 'flex', alignItems: 'baseline', gap: 10,
                      color: active ? 'var(--ink)' : 'var(--ink-2)',
                      fontWeight: active ? 600 : 400,
                      fontFamily: 'var(--serif)', fontSize: 14,
                      borderLeft: active ? '2px solid var(--accent)' : '2px solid transparent',
                    }}>
                      <span style={{
                        fontFamily: 'var(--mono)', fontSize: 10, color: active ? 'var(--accent)' : 'var(--ink-4)',
                        width: 18,
                      }}>{n.num}</span>
                      {n.label}
                    </button>
                  );
                })}
              </nav>
            </div>

            <div>
              <SectionLabel>Participants · 在场</SectionLabel>
              <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                {!forceMock && !apiMeta?.participants.length && !extraLabels.length && <span style={{ color: 'var(--ink-3)', fontSize: 12 }}>{shellDetail?.analysis?.attendanceNote ? '个人名单待补。' : '本场尚无可确认的参会人。'}</span>}
                {(forceMock
                  ? EXPERTS.filter(e => e.selected).map(e => ({ name: e.name, role: e.field, id: undefined as string | undefined }))
                  : apiMeta?.participants ?? []
                ).map((p, i) => {
                  const pid = (p as { id?: string }).id;
                  return (
                    <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                      <div style={{
                        width: 28, height: 28, borderRadius: 6, background: 'var(--paper-3)',
                        color: 'var(--ink-2)', fontFamily: 'var(--mono)', fontSize: 10, fontWeight: 600,
                        display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                      }}>{p.name.slice(0, 2)}</div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 500, lineHeight: 1.3 }}>{p.name}</div>
                        {p.role && <div style={{ fontSize: 10.5, color: 'var(--ink-3)', marginTop: 2 }}>{p.role}</div>}
                        {reviewLoaded && (
                          partReview[p.name]?.reviewed
                            ? <div style={{ fontSize: 10.5, color: '#059669', marginTop: 3, fontWeight: 500 }}>
                                ✓ 花名册 · {partReview[p.name].canonicalName}
                              </div>
                            : <div style={{ fontSize: 10.5, color: '#b45309', marginTop: 3 }}>未审核</div>
                        )}
                      </div>
                      {partReview[p.name]?.participantId && id && (
                        <button
                          onClick={() => setMergeFor({
                            id: pid ?? partReview[p.name].participantId,
                            name: p.name,
                            participantId: partReview[p.name].participantId,
                            candidates: partReview[p.name].candidates,
                            canLearnAlias: partReview[p.name].canLearnAlias, sourceVersion: partReview[p.name].sourceVersion,
                          })}
                          title="确认本场参会人"
                          style={{
                            flexShrink: 0, marginTop: 1,
                            padding: '2px 6px', border: '1px solid var(--line-2)',
                            background: 'transparent', borderRadius: 3, cursor: 'pointer',
                            fontFamily: 'var(--mono)', fontSize: 9.5, letterSpacing: 0.3,
                            color: 'var(--ink-3)', textTransform: 'uppercase',
                          }}
                        >确认→</button>
                      )}
                      {!forceMock && id && extraLabels.map(([name, entry]) =>
                  <button key={entry.participantId} type="button" onClick={() => setMergeFor({
                    ...entry, name, id: entry.participantId,
                  })}>{entry.reviewed ? '已确认参会' : '核对原稿标签'} · {name}</button>)}
              </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </aside>

      {/* ── Article body ── */}
      <main style={{ flex: 1, overflowY: 'auto', padding: isMobile ? '20px 16px 48px' : '48px 56px 80px', position: 'relative' }}>
        {/* Header */}
        <div style={{ maxWidth: 720 }}>
          {!isMobile && (
            <div style={{
              display: 'flex', alignItems: 'center', gap: 10, color: 'var(--ink-3)',
              fontFamily: 'var(--mono)', fontSize: 11, letterSpacing: 0.5,
            }}>
              <Dot color="var(--accent)" />
              会议纪要 · 深度解析版
              {forceMock && <><span style={{ color: 'var(--ink-4)' }}>|</span>由 3 位专家并行分析 · preset: standard</>}
            </div>
          )}
          <h1 style={{
            fontFamily: 'var(--serif)', fontWeight: 500,
            fontSize: isMobile ? 22 : 44,
            lineHeight: isMobile ? 1.3 : 1.12,
            letterSpacing: '-0.02em',
            margin: isMobile ? '0 0 6px' : '14px 0 8px',
          }}>
            {displayTitle}
          </h1>
          <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 4 }}>
            {apiMeta
              ? apiMeta.participants.length ? `参与者 ${apiMeta.participants.length} 人 · 深度解析` : '深度解析'
              : `参与者 6 人 · 发言 237 段`}
          </div>
        </div>

        <div style={{ height: 1, background: 'var(--line-2)', margin: isMobile ? '16px 0 24px' : '36px 0 44px', maxWidth: 860 }} />

        {/* Dimension content */}
        {dim === 'topics' && (
          <TopicBriefsView
            targetKind="meeting"
            targetId={id ?? shellDetail?.analysis?.meetingId}
            readOnly={shellDetail?.shared === true}
            sharedData={shellDetail?.presentation?.topics}
            sharedError={shellDetail?.presentation?.topicError}
            transcriptTurns={shellDetail?.transcript ?? shellDetail?.turns ?? shellDetail?.analysis?.turns}
            onEmptyOrError={fallbackTopicsToMinutes}
          />
        )}
        {dim === 'minutes'       && <SecMinutes       a={a} P={P} />}
        {dim === 'tension'       && <SecTension       a={a} isMock={forceMock} P={P} />}
        {dim === 'new_cognition' && <SecNewCognition  a={a} P={P} />}
        {dim === 'focus_map'     && <SecFocusMap      a={a} P={P} />}
        {dim === 'consensus'     && <SecConsensus a={a} P={P} resolve={resolvePositionOwner} />}
        {dim === 'cross_view'    && <SecCrossView     a={a} P={P} />}

        {/* R3-A · 改动一：质量审定段 — 文末，5D 雷达 + 评注，与 serif 风格契合 */}
        <SecQualityAudit />
      </main>

      {mergeFor && id && (
        <ParticipantMergeModal
          meetingId={id}
          participant={mergeFor}
          onClose={() => setMergeFor(null)}
          onMerged={() => {
            setMergeFor(null);
            // 合并后 mn_* 链上 fromId 全部 reassign + DELETE，detail 缓存仍指旧 id 会 404；
            // 直接 reload 让 Shell + VariantEditorial 重新拉 detail。
            window.location.reload();
          }}
        />
      )}
    </div>
  );
}

// R3-A · 改动一：A 视图吸收会议本身轴的「决策质量」
// 数据源：useMeetingHealth() — Shell 已统一拉好；此处只读不抓
// anchor: id='quality-section'，对应顶部"质量"徽章点击平滑滚动
function SecQualityAudit() {
  const isMobile = useIsMobile();
  const health = useMeetingHealth();
  const q = health?.quality;
  return (
    <section id="quality-section" style={{ marginTop: 56, paddingTop: 32, borderTop: '1px solid var(--line-2)', maxWidth: 860 }}>
      <SectionLabel>质量审定 · Decision Quality</SectionLabel>
      {!q ? (
        <div style={{ marginTop: 18, padding: '16px 20px', background: 'var(--paper-2)', borderRadius: 6, color: 'var(--ink-3)', fontSize: 12.5 }}>
          数据待生成 · 跑生成中心 → meta/decision_quality 后写入 mn_decision_quality
        </div>
      ) : (
        <div style={{ marginTop: 18 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, marginBottom: 18 }}>
            <div style={{ fontFamily: 'var(--serif)', fontSize: 36, fontWeight: 600, color: 'var(--ink)' }}>
              {q.overall.toFixed(2)}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-3)', fontFamily: 'var(--mono)' }}>
              五维加权 · 0..1 · 来自 mn_decision_quality
            </div>
          </div>
          <div style={{
            display: 'grid',
            gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(5, 1fr)',
            gap: isMobile ? 8 : 12,
          }}>
            {q.dims.map((d) => (
              <div key={d.id} style={{ background: 'var(--paper-2)', border: '1px solid var(--line-2)', borderRadius: 6, padding: 14 }}>
                <div style={{ fontSize: 11, color: 'var(--ink-3)', fontFamily: 'var(--mono)' }}>{d.label}</div>
                <div style={{ fontFamily: 'var(--serif)', fontSize: 22, fontWeight: 600, color: 'var(--ink)', marginTop: 4 }}>
                  {d.score.toFixed(2)}
                </div>
                <div style={{ height: 4, background: 'var(--line-2)', borderRadius: 2, marginTop: 8, overflow: 'hidden' }}>
                  <div style={{ width: `${Math.max(0, Math.min(1, d.score)) * 100}%`, height: '100%', background: 'oklch(0.55 0.16 285)' }} />
                </div>
                {d.note && (
                  <div style={{ fontSize: 11.5, color: 'var(--ink-2)', fontFamily: 'var(--serif)', fontStyle: 'italic', lineHeight: 1.5, marginTop: 10 }}>
                    {d.note}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export default VariantEditorial;
