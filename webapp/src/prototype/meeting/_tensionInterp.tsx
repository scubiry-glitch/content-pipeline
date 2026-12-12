// 张力解读：把 axes 里的认知偏差 / 心智模型 / 判断 / 情绪曲线张力峰按主题关键词配到每条张力上
// （P6.17 从原 B 工作台的张力详情移到「析 · 张力」卡片，逻辑照搬）
import { useEffect, useState } from 'react';
import { meetingNotesApi } from '../../api/meetingNotes';
import { Chip } from './_atoms';

export type TensionInterp = {
  biases: Array<{ id: string; bias_type: string; severity?: string; where_excerpt?: string }>;
  models: Array<{ id: string; model_name: string; outcome?: string; correctly_used?: boolean }>;
  judgments: Array<{ id: string; text: string; domain?: string; generality_score?: number }>;
  peakNote?: string;
};

type TensionLike = { id: string; topic?: unknown; summary?: unknown; intensity?: number };

// 中文 ≥2 字 token；长 token 再加双字滑窗，捕获双字关键词
function tokenize(s: string): string[] {
  const cleaned = (s ?? '').replace(/[，。、；：?？!！"「」『』()（）/\\\-—_.…]/g, ' ');
  const tokens = cleaned.split(/\s+/).filter((t) => t.length >= 2);
  const grams: string[] = [];
  for (const t of tokens) {
    grams.push(t);
    if (t.length >= 3) for (let i = 0; i + 2 <= t.length; i++) grams.push(t.slice(i, i + 2));
  }
  return Array.from(new Set(grams));
}

function score(haystack: string, kws: string[]): number {
  if (!haystack) return 0;
  let s = 0;
  for (const k of kws) if (k.length >= 2 && haystack.includes(k)) s += k.length >= 3 ? 2 : 1;
  return s;
}

export function computeTensionInterp(tensions: TensionLike[], axes: any): Record<string, TensionInterp> {
  const out: Record<string, TensionInterp> = {};
  if (!axes) return out;
  const biases: any[] = axes?.knowledge?.cognitive_biases ?? [];
  const models: any[] = axes?.knowledge?.mental_models ?? [];
  const judgments: any[] = axes?.knowledge?.judgments ?? [];
  const peaks: any[] = axes?.meta?.affect_curve?.tension_peaks ?? [];
  const peaksByRank = peaks.slice().sort((a, b) => Number(b.intensity ?? 0) - Number(a.intensity ?? 0));
  const byIntensity = tensions.slice().sort((x, y) => Number(y.intensity ?? 0) - Number(x.intensity ?? 0));
  for (const t of tensions) {
    const kws = tokenize(`${t.topic ?? ''} ${t.summary ?? ''}`);
    const top = <T,>(rows: T[], text: (r: T) => string, min = 1, prior: (r: T) => number = () => 0) => rows
      .map((r) => ({ r, s: score(text(r), kws) + prior(r) }))
      .filter((x) => x.s >= min)
      .sort((x, y) => y.s - x.s)
      .slice(0, 3)
      .map((x) => x.r);
    const rank = byIntensity.findIndex((x) => x.id === t.id);
    out[t.id] = {
      biases: top(biases, (b) => `${b.bias_type ?? ''} ${b.where_excerpt ?? ''}`).map((b) => ({
        id: String(b.id), bias_type: String(b.bias_type ?? ''), severity: b.severity, where_excerpt: b.where_excerpt,
      })),
      models: top(models, (m) => `${m.model_name ?? ''} ${m.outcome ?? ''}`).map((m) => ({
        id: String(m.id), model_name: String(m.model_name ?? ''), outcome: m.outcome, correctly_used: m.correctly_used,
      })),
      // 主题关键词 + generality_score 先验；高泛化度判断配上单个关键词即可入选
      judgments: top(judgments, (j) => `${j.text ?? ''} ${j.domain ?? ''}`, 1, (j) => Number(j.generality_score ?? 0)).map((j) => ({
        id: String(j.id), text: String(j.text ?? ''), domain: j.domain, generality_score: Number(j.generality_score ?? 0),
      })),
      peakNote: rank >= 0 && peaksByRank[rank]?.note ? String(peaksByRank[rank].note) : undefined,
    };
  }
  return out;
}

/** 会议 axes：成员页拉 /axes；分享页用 detail 里嵌入的 axes */
export function useMeetingAxes(id: string | undefined, forceMock: boolean, embedded: unknown): any {
  const [axes, setAxes] = useState<{ id: string | undefined; data: any } | null>(null);
  useEffect(() => {
    if (forceMock) { setAxes(null); return; }
    if (id) {
      let active = true;
      meetingNotesApi.getMeetingAxes(id).then((data) => { if (active) setAxes({ id, data }); }).catch(() => {});
      return () => { active = false; };
    }
    if (embedded && typeof embedded === 'object') setAxes({ id: undefined, data: embedded });
  }, [id, forceMock, embedded]);
  return axes && axes.id === id ? axes.data : null;
}

export function hasInterp(ip: TensionInterp | undefined): ip is TensionInterp {
  return Boolean(ip && (ip.biases.length || ip.models.length || ip.judgments.length || ip.peakNote));
}

const subLabel = { fontSize: 11, color: 'var(--ink-4)', marginBottom: 4 } as const;
const row = { fontSize: 13, lineHeight: 1.65, color: 'var(--ink-2)', marginTop: 4 } as const;

/** 张力卡片里的折叠面板；无匹配时不渲染 */
export function TensionInterpPanel({ ip }: { ip: TensionInterp | undefined }) {
  if (!hasInterp(ip)) return null;
  const n = ip.biases.length + ip.models.length + ip.judgments.length + (ip.peakNote ? 1 : 0);
  return (
    <details style={{
      marginTop: 14, padding: '10px 14px', background: 'var(--paper)',
      border: '1px solid var(--line-2)', borderRadius: 6,
    }}>
      <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600 }}>
        解读 · 偏差 / 心智模型 / 判断 <span style={{ color: 'var(--ink-4)', fontWeight: 400 }}>{n}</span>
      </summary>
      {ip.biases.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={subLabel}>认知偏差</div>
          {ip.biases.map((b) => (
            <div key={b.id} style={row}>
              <Chip tone="accent" style={{ fontSize: 10, padding: '1px 6px', marginRight: 6 }}>
                {b.bias_type}{b.severity ? ` · ${b.severity}` : ''}
              </Chip>
              {b.where_excerpt && <span style={{ fontFamily: 'var(--serif)', fontStyle: 'italic' }}>「{b.where_excerpt}」</span>}
            </div>
          ))}
        </div>
      )}
      {ip.models.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={subLabel}>心智模型</div>
          {ip.models.map((m) => (
            <div key={m.id} style={row}>
              <Chip tone="teal" style={{ fontSize: 10, padding: '1px 6px', marginRight: 6 }}>
                {m.model_name}{m.correctly_used === false ? ' · ⚠ 未对位' : ''}
              </Chip>
              <span>{m.outcome ?? ''}</span>
            </div>
          ))}
        </div>
      )}
      {ip.judgments.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={subLabel}>相关判断（泛化度高、主题相关）</div>
          {ip.judgments.map((j) => (
            <div key={j.id} style={row}>
              <Chip tone="ghost" style={{ fontSize: 10, padding: '1px 6px', marginRight: 6 }}>
                {j.domain ?? '通用'}{typeof j.generality_score === 'number' ? ` · ${j.generality_score.toFixed(2)}` : ''}
              </Chip>
              <span style={{ fontFamily: 'var(--serif)' }}>{j.text}</span>
            </div>
          ))}
        </div>
      )}
      {ip.peakNote && (
        <div style={{ marginTop: 10 }}>
          <div style={subLabel}>情绪曲线张力峰（按强度排名对应）</div>
          <div style={{ ...row, fontFamily: 'var(--serif)' }}>{ip.peakNote}</div>
        </div>
      )}
    </details>
  );
}
