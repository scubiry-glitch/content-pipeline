// 「析」视图共用的分析段落：张力 / 新认知 / 观点对位（P6.17 从原 A 视图移出）
import { useEffect, useState } from 'react';
import { meetingNotesApi } from '../../api/meetingNotes';
import { ANALYSIS, P as defaultP } from './_fixtures';
import type { Participant } from './_fixtures';
import { Icon, Avatar, Chip, MonoMeta, MockBadge, momentToText } from './_atoms';
import { tensionPartyIds, normalizeTensionMoments, presentationText } from './_apiAdapters';
import { TensionSourceEvidence } from './TensionSourceEvidence';
import { useIsMobile } from '../../shared/useIsMobile';
import { TensionInterpPanel, type TensionInterp } from './_tensionInterp';
import { AskButton, type AskRespondentRef } from '../../apps/meeting/ask/askContext';

type PFn = (id: string) => Participant;

// ── Section header helper ──
export function sectionHeader(num: string, title: string, sub: string) {
  return (
    <header style={{ marginBottom: 28, maxWidth: 720 }}>
      {num && <div style={{
        fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--ink-4)', letterSpacing: '0.14em',
        textTransform: 'uppercase',
      }}>§ {num}</div>}
      <h2 style={{
        fontFamily: 'var(--serif)', fontWeight: 500,
        fontSize: 'clamp(20px, 4vw, 30px)', letterSpacing: '-0.01em',
        margin: '6px 0 10px',
      }}>{title}</h2>
      <p style={{ fontSize: 14, color: 'var(--ink-2)', lineHeight: 1.55, margin: 0, maxWidth: 620 }}>{sub}</p>
    </header>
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
export function SecTension({ a, isMock, P = defaultP, onAsk, interp }: {
  a: typeof ANALYSIS; isMock?: boolean; P?: PFn;
  /** 张力级「追问」入口（分享页不传） */
  onAsk?: (t: typeof ANALYSIS.tension[number]) => void;
  /** axes 解读（偏差 / 心智模型 / 判断 / 张力峰），按张力 id */
  interp?: Record<string, TensionInterp>;
}) {
  const isMobile = useIsMobile();
  return (
    <section>
      {/* 手机上 tab 已写明「张力 n」，省掉段落标题 */}
      {!isMobile && (
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
          {sectionHeader('', '张力', '不是冲突 —— 是未解的推拉。每一条张力附带触发点、强度与未化解的残留。')}
          {isMock && <MockBadge style={{ marginTop: 6, flexShrink: 0 }} />}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: isMobile ? 14 : 24, maxWidth: 760 }}>
        {(a.tension ?? []).map((t) => {
          const between = t.between ?? [];
          const a1 = between.length > 0 ? P(between[0]) : null;
          const a2 = between.length > 1 ? P(between[1]) : null;
          return (
            <article key={t.id} style={{
              border: '1px solid var(--line-2)', borderRadius: 6, padding: isMobile ? '14px 14px' : '20px 22px',
              background: 'var(--paper-2)',
            }}>
              {/* 手机：双方一行（名字可换行，不再被挤成竖排），强度与追问另起一行 */}
              <div style={{
                display: 'flex', alignItems: isMobile ? 'stretch' : 'center', justifyContent: 'space-between',
                flexDirection: isMobile ? 'column-reverse' : 'row', gap: isMobile ? 8 : 0, marginBottom: isMobile ? 10 : 14,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 6 : 10, flexWrap: isMobile ? 'wrap' : 'nowrap', minWidth: 0 }}>
                  {a1 && <><Avatar p={a1} size={isMobile ? 22 : 26} /><span style={{ fontSize: 13, color: 'var(--ink-2)' }}>{a1.name}</span></>}
                  {isMobile ? <span style={{ color: 'var(--ink-4)' }}>↔</span> : <TensionArrow intensity={t.intensity} />}
                  {a2 && <><span style={{ fontSize: 13, color: 'var(--ink-2)' }}>{a2.name}</span><Avatar p={a2} size={isMobile ? 22 : 26} /></>}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, justifyContent: isMobile ? 'space-between' : undefined }}>
                  {isMobile ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <TensionArrow intensity={t.intensity} />
                      <MonoMeta>强度 {(t.intensity * 100).toFixed(0)}</MonoMeta>
                    </div>
                  ) : <MonoMeta>强度 {(t.intensity * 100).toFixed(0)}</MonoMeta>}
                  {onAsk && (
                    <button type="button" onClick={() => onAsk(t)} title="就这条张力提问" style={{
                      padding: '2px 8px', borderRadius: 5, cursor: 'pointer', fontSize: 11.5,
                      border: '1px solid var(--accent)', background: 'var(--accent-soft)', color: 'oklch(0.32 0.1 40)',
                    }}>问</button>
                  )}
                </div>
              </div>
              <div style={{ fontFamily: 'var(--serif)', fontWeight: 600, fontSize: isMobile ? 16 : 17, letterSpacing: '-0.005em' }}>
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
              <TensionInterpPanel ip={interp?.[t.id]} />
            </article>
          );
        })}
      </div>
    </section>
  );
}

// ── SecNewCognition ──
export function SecNewCognition({ a, P = defaultP }: { a: typeof ANALYSIS; P?: PFn }) {
  const isMobile = useIsMobile();
  return (
    <section>
      {sectionHeader('', '新认知', '会议前后，谁的信念被更新？谁被什么触发？')}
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

// 观点对位的预选回答者：主张方 + 不附议的人（最多 3 位，模拟）；不足两位时补上「本会」
function crossViewRespondents(v: typeof ANALYSIS.crossView[number], P: PFn): AskRespondentRef[] {
  const ids = [v.claimBy, ...(v.responses ?? []).filter((r) => r.stance !== 'support').map((r) => r.who)]
    .filter((x, i, arr) => x && arr.indexOf(x) === i).slice(0, 3);
  const people: AskRespondentRef[] = ids.map((id) => ({ kind: 'participant', id: String(id), name: P(id).name }));
  return people.length >= 2 ? people : [{ kind: 'meeting', name: '本会' }, ...people];
}

// ── SecCrossView ──
export function SecCrossView({ a, P = defaultP }: { a: typeof ANALYSIS; P?: PFn }) {
  const isMobile = useIsMobile();
  const stanceTone: Record<string, 'accent' | 'teal' | 'amber' | 'ghost'> = {
    support: 'accent', oppose: 'teal', partial: 'amber', neutral: 'ghost',
  };
  const stanceLabel: Record<string, string> = {
    support: '附议', oppose: '反对', partial: '部分认同', neutral: '中性',
  };
  return (
    <section>
      {sectionHeader('', '观点对位', '对一条关键主张，其他人如何回应？')}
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
                  <span style={{ fontSize: 12.5, color: 'var(--ink-2)', flex: 1, minWidth: 0 }}>{claimer.name} 主张</span>
                  <AskButton title="让主张方和持不同意见的人各自回答" focus={{
                    kind: '观点', title: presentationText(v.claim),
                    text: (v.responses ?? []).map((r) => `${P(r.who).name}（${stanceLabel[r.stance] ?? r.stance}）：${presentationText(r.text)}`).join('\n'),
                  }} respondents={crossViewRespondents(v, P)} />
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
                      display: 'grid', gridTemplateColumns: isMobile ? 'auto 1fr' : '110px 72px 1fr', gap: isMobile ? '6px 10px' : 16, alignItems: 'center',
                      padding: '12px 0', borderTop: '1px solid var(--line-2)',
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Avatar p={rp} size={22} />
                        <span style={{ fontSize: 12.5 }}>{rp.name}</span>
                      </div>
                      <Chip tone={stanceTone[r.stance]}>{stanceLabel[r.stance]}</Chip>
                      <div style={{ fontSize: 13.5, lineHeight: 1.55, fontFamily: 'var(--serif)', color: 'var(--ink-2)', ...(isMobile ? { gridColumn: '1 / -1' } : {}) }}>{presentationText(r.text)}</div>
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


// 张力卡片：独立接口 /meetings/:id/tensions（带原文核对结果），有数据时覆盖 detail 里的张力
export function useMeetingTensionCards(id: string | undefined, forceMock: boolean): typeof ANALYSIS.tension | null {
  const [state, setState] = useState<{ id: string; cards: typeof ANALYSIS.tension } | null>(null);
  useEffect(() => {
    if (forceMock || !id) return;
    let active = true;
    meetingNotesApi.getMeetingTensions(id)
      .then((data) => {
        if (active && data?.items?.length) {
          setState({ id, cards: data.items.map((t) => ({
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
  return !forceMock && id && state?.id === id ? state.cards : null;
}
