// P6.18「问」：选择回答者——本会 / 本场参会人（模拟）/ 专家 / 花名册（模拟）
import { useMemo, useState } from 'react';
import { respondentKey, type AskRespondentRef } from './askContext';

export interface AskRespondentData {
  participants: Array<{ id: string; name: string; role: string | null; rawLabel: string | null; confirmedPersonId: string | null; turnCount: number }>;
  roster: Array<{ id: string; name: string; role: string | null; org: string | null }>;
  experts: Array<{ id: string; name: string; title: string | null; domains: string[]; recommended: boolean }>;
}

const MAX_SELECTED = 4;

function Row({ label, sub, tag, active, disabled, onClick }: {
  label: string; sub?: string | null; tag?: string; active: boolean; disabled?: boolean; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled && !active} style={{
      display: 'flex', alignItems: 'flex-start', gap: 8, width: '100%', textAlign: 'left',
      padding: '7px 8px', border: 0, borderRadius: 6, cursor: disabled && !active ? 'default' : 'pointer',
      background: active ? 'var(--accent-soft, #fff7ed)' : 'transparent', opacity: disabled && !active ? 0.45 : 1,
      fontFamily: 'var(--sans)',
    }}>
      <span style={{
        width: 15, height: 15, marginTop: 2, borderRadius: 4, flexShrink: 0, fontSize: 11, lineHeight: '13px', textAlign: 'center',
        border: `1px solid ${active ? 'var(--accent, #c2410c)' : 'var(--line, #d6d3d1)'}`,
        background: active ? 'var(--accent, #c2410c)' : 'var(--paper)', color: 'var(--paper, #fff)',
      }}>{active ? '✓' : ''}</span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ fontSize: 13, color: 'var(--ink)' }}>{label}</span>
        {tag && <span style={{ marginLeft: 6, fontSize: 10.5, color: 'var(--ink-4)' }}>{tag}</span>}
        {sub && <span style={{ display: 'block', fontSize: 11.5, color: 'var(--ink-3)', lineHeight: 1.45, marginTop: 1 }}>{sub}</span>}
      </span>
    </button>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ fontSize: 11, color: 'var(--ink-4)', padding: '0 8px 3px', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <span>{title}</span>{hint && <span>{hint}</span>}
      </div>
      {children}
    </div>
  );
}

export function RespondentPicker({ data, loading, error, selected, onToggle, onDone }: {
  data: AskRespondentData | null;
  loading: boolean;
  error: string | null;
  selected: AskRespondentRef[];
  onToggle: (r: AskRespondentRef) => void;
  onDone: () => void;
}) {
  const [q, setQ] = useState('');
  const keys = useMemo(() => new Set(selected.map(respondentKey)), [selected]);
  const full = selected.length >= MAX_SELECTED;
  const needle = q.trim().toLowerCase();
  const hit = (...parts: Array<string | null | undefined>) => !needle || parts.some((p) => p && p.toLowerCase().includes(needle));

  const participants = (data?.participants ?? []).filter((p) => hit(p.name, p.role, p.rawLabel));
  const experts = (data?.experts ?? []).filter((e) => (needle ? hit(e.name, e.title, ...e.domains) : e.recommended)).slice(0, needle ? 12 : 6);
  const roster = (data?.roster ?? []).filter((p) => hit(p.name, p.role, p.org)).slice(0, needle ? 20 : 6);
  const toggle = (r: AskRespondentRef) => onToggle(r);

  return (
    <div style={{ border: '1px solid var(--line-2)', borderRadius: 8, background: 'var(--paper)', padding: 8 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜参会人、专家、花名册…" autoFocus style={{
          flex: 1, minWidth: 0, padding: '6px 9px', fontSize: 13, border: '1px solid var(--line)', borderRadius: 6,
          background: 'var(--paper)', color: 'var(--ink)', fontFamily: 'var(--sans)',
        }} />
        <button type="button" onClick={onDone} style={{
          padding: '6px 10px', fontSize: 12.5, borderRadius: 6, border: '1px solid var(--ink)', background: 'var(--ink)', color: 'var(--paper)', cursor: 'pointer',
        }}>完成</button>
      </div>
      <div style={{ fontSize: 11, color: 'var(--ink-4)', padding: '6px 8px 0' }}>
        最多选 {MAX_SELECTED} 位，同一个问题依次回答。参会人和花名册里的人是<b>模拟</b>回答，依据他们的发言和历史记录。
      </div>
      <div style={{ maxHeight: 'min(52vh, 420px)', overflowY: 'auto' }}>
        {hit('本会', '会议') && (
          <Section title="会议">
            <Row label="本会" sub="基于原文和分析结果回答" active={keys.has('meeting')} disabled={full} onClick={() => toggle({ kind: 'meeting', name: '本会' })} />
          </Section>
        )}
        {loading && <div style={{ fontSize: 12, color: 'var(--ink-3)', padding: 8 }}>加载候选人…</div>}
        {error && <div style={{ fontSize: 12, color: 'var(--danger, #b91c1c)', padding: 8 }}>{error}</div>}
        {participants.length > 0 && (
          <Section title="本场参会人" hint="模拟">
            {participants.map((p) => (
              <Row key={p.id} label={p.name} tag={p.turnCount ? `发言 ${p.turnCount} 段` : '本场无发言'}
                sub={p.role} active={keys.has(`participant:${p.id}`)} disabled={full}
                onClick={() => toggle({ kind: 'participant', id: p.id, name: p.name })} />
            ))}
          </Section>
        )}
        {experts.length > 0 && (
          <Section title={needle ? '专家' : '专家 · 按本场主题推荐'} hint={needle ? undefined : '搜索可找全部'}>
            {experts.map((e) => (
              <Row key={e.id} label={e.name} sub={e.title ?? e.domains.slice(0, 3).join('、')}
                active={keys.has(`expert:${e.id}`)} disabled={full}
                onClick={() => toggle({ kind: 'expert', expertId: e.id, name: e.name })} />
            ))}
          </Section>
        )}
        {roster.length > 0 && (
          <Section title={needle ? '花名册' : '花名册 · 未参会的人'} hint="模拟">
            {roster.map((p) => (
              <Row key={p.id} label={p.name} sub={[p.role, p.org].filter(Boolean).join(' · ') || null}
                active={keys.has(`person:${p.id}`)} disabled={full}
                onClick={() => toggle({ kind: 'person', personId: p.id, name: p.name })} />
            ))}
          </Section>
        )}
        {!loading && needle && !participants.length && !experts.length && !roster.length && (
          <div style={{ fontSize: 12, color: 'var(--ink-3)', padding: 8 }}>没有匹配「{q}」的人</div>
        )}
      </div>
    </div>
  );
}
