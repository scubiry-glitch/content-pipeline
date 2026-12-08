// webapp/src/apps/ceo/planning/SelfIdentitySettingsPanel.tsx
// CEO 设置 · "我是谁"：显式绑定当前工作区在会议记录中对应的人物，供阳台三个问题与自我视角使用

import { useEffect, useState } from 'react';
import { API_KEY, BASE_URL } from '../../../api/client';

interface IdentityState {
  selfPersonId: string | null;
  selfPersonName: string | null;
  source: 'configured' | 'inferred' | 'none';
  candidates: Array<{ id: string; name: string; meetings: number }>;
}

function buildHeaders(hasBody: boolean): Record<string, string> {
  const h: Record<string, string> = {};
  if (hasBody) h['Content-Type'] = 'application/json';
  try {
    const bearer = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_bearer_token') : null;
    if (bearer) h.Authorization = `Bearer ${bearer}`;
    else if (API_KEY) h['X-API-Key'] = API_KEY;
  } catch {
    if (API_KEY) h['X-API-Key'] = API_KEY;
  }
  return h;
}

export function SelfIdentitySettingsPanel({ onSaved }: { onSaved?: (msg: string) => void }) {
  const [data, setData] = useState<IdentityState | null>(null);
  const [selectedId, setSelectedId] = useState<string>('');
  const [saving, setSaving] = useState(false);

  const load = async () => {
    try {
      const res = await fetch(`${BASE_URL.replace(/\/$/, '')}/ceo/settings/identity`, {
        credentials: 'include',
        headers: buildHeaders(false),
      });
      if (!res.ok) return;
      const d = (await res.json()) as Partial<IdentityState>;
      if (!d || typeof d !== 'object' || !('source' in d)) return;
      setData({
        selfPersonId: d.selfPersonId ?? null,
        selfPersonName: d.selfPersonName ?? null,
        source: d.source ?? 'none',
        candidates: Array.isArray(d.candidates) ? d.candidates : [],
      });
      setSelectedId(d.selfPersonId ?? '');
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${BASE_URL.replace(/\/$/, '')}/ceo/settings/identity`, {
        method: 'PUT',
        credentials: 'include',
        headers: buildHeaders(true),
        body: JSON.stringify({ selfPersonId: selectedId || null }),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok || !r?.ok) {
        onSaved?.(`个人身份保存失败：${r?.error ?? '未知错误'}`);
        return;
      }
      await load();
      const name = r.identity?.selfPersonName;
      onSaved?.(name ? `已设定当前视角人物为「${name}」（阳台三个问题将以此视角生成）` : '已清除显式绑定，恢复自动推断');
    } finally {
      setSaving(false);
    }
  };

  if (!data) return null;

  return (
    <section
      style={{
        padding: '14px 18px',
        borderRadius: 12,
        border: '1px solid rgba(217,184,142,0.18)',
        background: 'rgba(255,255,255,0.025)',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
      }}
    >
      <div>
        <div style={{ fontSize: 13.5, fontWeight: 600, color: '#F4EEE1' }}>
          我是谁（阳台与自我视角绑定）
        </div>
        <div style={{ fontSize: 12, color: 'rgba(244,238,225,0.62)', marginTop: 2 }}>
          当前识别：
          <strong style={{ color: '#D9B88E' }}>{data.selfPersonName ?? '未识别'}</strong>
          {data.source === 'configured' ? ' · 已显式设定' : data.source === 'inferred' ? ' · 当前靠高频发言自动推断，建议明确设定' : ''}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <select
          aria-label="选择我在会议里对应的人物"
          value={selectedId}
          onChange={(e) => setSelectedId(e.target.value)}
          style={{
            background: '#0F0E15',
            color: '#F4EEE1',
            border: '1px solid rgba(217,184,142,0.32)',
            borderRadius: 6,
            padding: '6px 10px',
            fontSize: 12.5,
            minWidth: 180,
          }}
        >
          <option value="">自动推断（发言最多）</option>
          {data.candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}（近90天 {c.meetings} 场）
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          style={{
            padding: '6px 14px',
            borderRadius: 6,
            border: 'none',
            background: '#D9B88E',
            color: '#17121E',
            fontWeight: 600,
            fontSize: 12.5,
            cursor: saving ? 'default' : 'pointer',
          }}
        >
          {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </section>
  );
}
