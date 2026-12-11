// ADR-006 P6.2：系统设置「文档归档」。全局设置，只给超级管理员显示；保存带版本号，别人改过会提示刷新。
import { useCallback, useEffect, useState } from 'react';
import { archiveSettingsApi, type ArchiveSettings, type ArchiveSettingsView } from '../api/client';

const TIER_LABEL = { low: '低及以上（全部）', medium: '中及以上', high: '仅高' } as const;

/** 暂缓名单的文本形式：每行「指纹 备注」 */
export function holdsToText(holds: ArchiveSettings['holds']) {
  return holds.map((h) => (h.note ? `${h.sha256} ${h.note}` : h.sha256)).join('\n');
}

export function textToHolds(text: string): { holds: ArchiveSettings['holds']; bad: string[] } {
  const holds: ArchiveSettings['holds'] = [];
  const bad: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const [sha, ...rest] = t.split(/\s+/);
    if (!/^[a-f0-9]{64}$/i.test(sha)) bad.push(t);
    else if (!seen.has(sha.toLowerCase())) {
      seen.add(sha.toLowerCase());
      holds.push({ sha256: sha.toLowerCase(), note: rest.join(' ') });
    }
  }
  return { holds, bad };
}

function errorMessage(err: unknown) {
  const e = err as { response?: { data?: { message?: string } }; message?: string };
  return e.response?.data?.message || e.message || '请求失败';
}

export function ArchiveSettingsSection() {
  const [view, setView] = useState<ArchiveSettingsView | null>(null);
  const [draft, setDraft] = useState<ArchiveSettings | null>(null);
  const [holdsText, setHoldsText] = useState('');
  const [reasonsText, setReasonsText] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);

  const adopt = useCallback((v: ArchiveSettingsView) => {
    setView(v);
    setDraft(v.settings);
    setHoldsText(holdsToText(v.settings.holds));
    setReasonsText(v.settings.secretReasons.join('、'));
  }, []);

  const load = useCallback(() => {
    setError('');
    archiveSettingsApi.get().then(adopt).catch((e) => setError(errorMessage(e)));
  }, [adopt]);

  useEffect(load, [load]);

  const parsedHolds = textToHolds(holdsText);
  const set = <K extends keyof ArchiveSettings>(key: K, value: ArchiveSettings[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  async function save() {
    if (!view || !draft) return;
    if (parsedHolds.bad.length) {
      setStatus(`暂缓名单有 ${parsedHolds.bad.length} 行不是有效指纹`);
      return;
    }
    setSaving(true);
    setStatus('');
    try {
      const secretReasons = reasonsText.split(/[、,，\s]+/).map((s) => s.trim()).filter(Boolean);
      adopt(await archiveSettingsApi.save(view.revision, { ...draft, secretReasons, holds: parsedHolds.holds }));
      setStatus('已保存');
    } catch (e) {
      setStatus(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="settings-section" aria-label="文档归档">
      <h2 className="section-title">🗂️ 文档归档</h2>
      {error && <p className="setting-desc" style={{ color: '#ef4444' }}>{error}</p>}
      {!view && !error && <p className="setting-desc">加载中...</p>}
      {view && draft && (
        <>
          {(['98wiki', '99wiki', ...(draft.workspaces['public-affairs'] ? ['public-affairs' as const] : [])] as const).map((domain) => (
            <div className="setting-item" key={domain}>
              <div className="setting-info">
                <label className="setting-label" htmlFor={`archive-ws-${domain}`}>{domain} 进入工作区</label>
                <p className="setting-desc">这个来源的文档导入到哪个知识库工作区</p>
              </div>
              <select
                id={`archive-ws-${domain}`}
                className="setting-select"
                value={draft.workspaces[domain]}
                onChange={(e) => set('workspaces', { ...draft.workspaces, [domain]: e.target.value })}
              >
                {view.workspaces.map((w) => (
                  <option key={w.slug} value={w.slug}>{w.name}（{w.slug}）</option>
                ))}
              </select>
            </div>
          ))}

          <div className="setting-item">
            <div className="setting-info">
              <label className="setting-label" htmlFor="archive-secret">按机密处理的密级理由</label>
              <p className="setting-desc">抽取时按 vm46 关键词识别密级；命中这些理由的按「机密」，其余有理由的按「内部」。用顿号分隔</p>
            </div>
            <input id="archive-secret" className="setting-select" value={reasonsText} onChange={(e) => setReasonsText(e.target.value)} />
          </div>

          <div className="setting-item">
            <div className="setting-info">
              <label className="setting-label" htmlFor="archive-auto">自动发布到知识库</label>
              <p className="setting-desc">关闭时只抽取不导入，由人工预演后导入</p>
            </div>
            <input
              id="archive-auto"
              type="checkbox"
              checked={draft.autoPublish.enabled}
              onChange={(e) => set('autoPublish', { ...draft.autoPublish, enabled: e.target.checked })}
            />
          </div>

          <div className="setting-item">
            <div className="setting-info">
              <label className="setting-label" htmlFor="archive-tier">自动发布的最低信号层级</label>
            </div>
            <select
              id="archive-tier"
              className="setting-select"
              value={draft.autoPublish.minSignalTier}
              onChange={(e) =>
                set('autoPublish', { ...draft.autoPublish, minSignalTier: e.target.value as ArchiveSettings['autoPublish']['minSignalTier'] })
              }
            >
              {Object.entries(TIER_LABEL).map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </div>

          <div className="setting-item">
            <div className="setting-info">
              <label className="setting-label" htmlFor="archive-meeting">与会议重复的文件自动暂缓</label>
              <p className="setting-desc">正文开头与已导入会议一致的文件不再当文档导入</p>
            </div>
            <input
              id="archive-meeting"
              type="checkbox"
              checked={draft.autoHoldMeetingFiles}
              onChange={(e) => set('autoHoldMeetingFiles', e.target.checked)}
            />
          </div>

          <div className="setting-item" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
            <div className="setting-info" style={{ marginBottom: 8 }}>
              <label className="setting-label" htmlFor="archive-holds">暂缓名单（{parsedHolds.holds.length} 份）</label>
              <p className="setting-desc">这些文件不导入知识库。每行一个：文件指纹（64 位），后面可跟备注</p>
            </div>
            <textarea
              id="archive-holds"
              rows={6}
              spellCheck={false}
              style={{ fontFamily: 'monospace', fontSize: 12, width: '100%' }}
              value={holdsText}
              onChange={(e) => setHoldsText(e.target.value)}
            />
            {parsedHolds.bad.length > 0 && (
              <p className="setting-desc" style={{ color: '#ef4444' }}>无效行：{parsedHolds.bad.slice(0, 3).join('；')}</p>
            )}
          </div>

          <div className="setting-item">
            <div className="setting-info">
              <label className="setting-label" htmlFor="archive-interval">抽取间隔（分钟）</label>
              <p className="setting-desc">本机从原件抽取正文的频率，15–1440</p>
            </div>
            <input
              id="archive-interval"
              type="number"
              min={15}
              max={1440}
              className="setting-select"
              value={draft.ingestIntervalMinutes}
              onChange={(e) => set('ingestIntervalMinutes', Number(e.target.value))}
            />
          </div>

          <div className="setting-item">
            <div className="setting-info">
              <label className="setting-label" htmlFor="archive-enrich">每日文档分析</label>
              <p className="setting-desc">5W2H、事实核查、专家视角、共识分歧（与 vm46 同一提示词，模型 glm-5.3-flash）。关闭后每日任务直接跳过</p>
            </div>
            <input
              id="archive-enrich"
              type="checkbox"
              checked={draft.enrichment.enabled}
              onChange={(e) => set('enrichment', { ...draft.enrichment, enabled: e.target.checked })}
            />
          </div>

          <div className="setting-item">
            <div className="setting-info">
              <label className="setting-label" htmlFor="archive-enrich-at">分析时间 / 每次最多</label>
              <p className="setting-desc">时间由 T3 调度线程「会议纪要内容质量 QC」的每日任务决定，这里改了要同步改那条任务</p>
            </div>
            <span style={{ display: 'flex', gap: 8 }}>
              <input
                id="archive-enrich-at"
                type="time"
                className="setting-select"
                value={draft.enrichment.dailyAt}
                onChange={(e) => set('enrichment', { ...draft.enrichment, dailyAt: e.target.value })}
              />
              <input
                aria-label="每次最多分析份数"
                type="number"
                min={1}
                max={1000}
                className="setting-select"
                value={draft.enrichment.maxPerRun}
                onChange={(e) => set('enrichment', { ...draft.enrichment, maxPerRun: Number(e.target.value) })}
              />
            </span>
          </div>

          <div className="config-actions">
            <span className="setting-desc">
              第 {view.revision} 版 · {new Date(view.updatedAt).toLocaleString()}
              {view.updatedBy ? ` · ${view.updatedBy}` : ''}
            </span>
            {status && <span className="save-status">{status}</span>}
            <button className="btn-save" onClick={load} disabled={saving}>放弃修改</button>
            <button className="btn-save" onClick={save} disabled={saving}>
              {saving ? '保存中...' : '保存'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
