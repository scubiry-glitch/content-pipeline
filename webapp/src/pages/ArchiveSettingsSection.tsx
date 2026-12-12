// ADR-006 P6.2：系统设置「文档归档」。全局设置，只给超级管理员显示；保存带版本号，别人改过会提示刷新。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock3, FolderInput, ShieldCheck } from 'lucide-react';
import { archiveSettingsApi, type ArchiveSettings, type ArchiveSettingsView } from '../api/client';
import './ArchiveSettingsSection.css';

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

const domains = ['98wiki', '99wiki', 'public-affairs'] as const;

function edit(settings: ArchiveSettings) {
  return {
    ...settings.workspaces,
    secret: settings.secretReasons.join('、'),
    auto: settings.autoPublish.enabled,
    tier: settings.autoPublish.minSignalTier,
    meeting: settings.autoHoldMeetingFiles,
    holds: holdsToText(settings.holds),
    interval: String(settings.ingestIntervalMinutes),
    enrich: settings.enrichment.enabled,
    at: settings.enrichment.dailyAt,
    max: String(settings.enrichment.maxPerRun),
  };
}
type Fields = ReturnType<typeof edit>;

function integerIn(text: string, min: number, max: number) {
  return /^\d+$/.test(text) && Number(text) >= min && Number(text) <= max;
}

function validate(view: ArchiveSettingsView, initial: Fields, draft: Fields) {
  const errors: Partial<Record<keyof Fields, string>> = {};
  const workspaces = { ...view.settings.workspaces };
  for (const domain of domains) {
    if (initial[domain] === undefined) continue;
    const target = draft[domain];
    if (view.workspaces.some(w => w.slug === target)) workspaces[domain] = target;
    else errors[domain] = '该工作区已不可用，请重新选择。';
  }
  // 仅转换改过的文本，避免修改其他字段时丢失备注或既有密级理由中的空格。
  const { holds, bad } = draft.holds === initial.holds
    ? { holds: view.settings.holds, bad: [] }
    : textToHolds(draft.holds);
  if (bad.length) {
    const first = draft.holds.split('\n').findIndex(line => line.trim() === bad[0]) + 1;
    errors.holds = `有 ${bad.length} 行不是有效指纹。请从第 ${first} 行开始检查，每行以 64 位十六进制字符开头。`;
  } else if (holds.length > 5000) errors.holds = '暂缓名单最多 5000 份。';
  else if (holds.some(h => h.note.length > 200)) errors.holds = '每条备注最多 200 字。';
  const secretReasons = draft.secret === initial.secret
    ? view.settings.secretReasons
    : draft.secret.split(/[、,，\s]+/).filter(Boolean);
  if (secretReasons.length > 20 || secretReasons.some(s => s.length > 20)) {
    errors.secret = '最多 20 个理由，每个不超过 20 字。';
  }
  if (!integerIn(draft.interval, 15, 1440)) errors.interval = '请输入 15 到 1440 之间的整数。';
  if (!integerIn(draft.max, 1, 1000)) errors.max = '请输入 1 到 1000 之间的整数。';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.at)) errors.at = '请选择有效的时间。';
  const settings: ArchiveSettings = {
    workspaces, secretReasons, holds,
    autoHoldMeetingFiles: draft.meeting,
    autoPublish: { enabled: draft.auto, minSignalTier: draft.tier },
    ingestIntervalMinutes: Number(draft.interval),
    enrichment: { enabled: draft.enrich, dailyAt: draft.at, maxPerRun: Number(draft.max) },
  };
  return { errors, settings };
}

function failure(err: unknown, fallback: string) {
  const { status, data } = (err as { response?: { status: number; data?: { message?: string } } })?.response ?? {};
  if (status === 401) return '登录已过期，请重新登录。';
  if (status === 403) return '只有超级管理员可以管理文档归档。';
  if (status === 400 && data?.message) return data.message;
  return fallback;
}

export function ArchiveSettingsSection() {
  const [view, setView] = useState<ArchiveSettingsView | null>(null);
  const [changes, setChanges] = useState<Partial<Fields>>({});
  const [pending, setPending] = useState<'load' | 'save' | null>('load');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const request = useRef(0);
  const writing = useRef(false);

  const adopt = useCallback((next: ArchiveSettingsView) => {
    if (!next?.settings || !next.revision || !Array.isArray(next.workspaces)) throw new Error('归档设置不完整');
    setView(next);
    setChanges({});
    setConflict(false);
    setError('');
  }, []);

  const load = useCallback(async () => {
    const id = ++request.current;
    setPending('load');
    setError('');
    setSaved(false);
    try {
      const next = await archiveSettingsApi.get();
      if (id === request.current) adopt(next);
    } catch (err) {
      if (id === request.current) setError(failure(err, '读取归档设置失败，请检查网络后重试。'));
    } finally {
      if (id === request.current) setPending(null);
    }
  }, [adopt]);

  useEffect(() => {
    void load();
    return () => { request.current++; };
  }, [load]);

  const initial = useMemo(() => view && edit(view.settings), [view]);
  const heading = <header className="ar-intro">
    <h2>文档归档</h2>
    <p>这里的设置对所有工作区生效，仅超级管理员可修改。</p>
  </header>;
  if (!view || !initial) return (
    <section className="pref-archive" aria-label="文档归档">
      {heading}
      {error ? <div className="pref-card ar-load">
        <p role="alert">{error}</p>
        <button className="pref-button" type="button" onClick={load}>重试</button>
      </div> : <p role="status">正在读取归档设置…</p>}
    </section>
  );

  const draft = { ...initial, ...changes };
  const dirty = (Object.keys(changes) as (keyof Fields)[]).some(k => draft[k] !== initial[k]);
  const { errors, settings } = validate(view, initial, draft);
  const locked = pending !== null || conflict;
  const canSave = dirty && !locked && !Object.keys(errors).length;

  const update = (patch: Partial<Fields>) => {
    setSaved(false);
    setError('');
    setChanges(previous => ({ ...previous, ...patch }));
  };
  const discard = () => {
    setChanges({});
    setSaved(false);
    setError('');
  };
  const save = async () => {
    if (!canSave || writing.current) return;
    writing.current = true;
    const id = ++request.current;
    setPending('save');
    setError('');
    try {
      const next = await archiveSettingsApi.save(view.revision, settings);
      if (id !== request.current) return;
      adopt(next);
      setSaved(true);
    } catch (err) {
      if (id !== request.current) return;
      if ((err as { response?: { status?: number } })?.response?.status === 409) {
        setConflict(true);
        setError('其他管理员已更新设置。请先复制要保留的修改，再刷新并重新编辑。');
      } else {
        setError(failure(err, '未能保存，修改仍保留。请检查网络后重新保存。'));
      }
    } finally {
      writing.current = false;
      if (id === request.current) setPending(null);
    }
  };
  const invalid = (key: keyof Fields) => ({
    'aria-invalid': Boolean(errors[key]),
    'aria-describedby': errors[key] ? 'archive-error-' + key : undefined,
  });
  const hint = (key: keyof Fields) => errors[key] &&
    <p role="alert" id={'archive-error-' + key}>{errors[key]}</p>;

  return (
    <section className="pref-archive" aria-label="文档归档" data-dirty={dirty} aria-busy={pending !== null}>
      {heading}
      <div className="pref-card ar-block">
        <h3><FolderInput size={17} aria-hidden="true" />来源与发布</h3>
        <p>为每个文档来源选择接收文件的工作区。</p>
        <div className="ar-sources">
          {domains.map(domain => initial[domain] !== undefined && <div key={domain} className="ar-field">
            <label htmlFor={'archive-ws-' + domain}>{domain}</label>
            <select id={'archive-ws-' + domain} value={draft[domain]} disabled={locked}
              {...invalid(domain)} onChange={e => update({ [domain]: e.target.value })}>
              {errors[domain] && <option disabled value={draft[domain]}>{draft[domain]}（不可用）</option>}
              {view.workspaces.map(w => (
                <option key={w.slug} value={w.slug}>{w.name === w.slug ? w.name : w.name + '（' + w.slug + '）'}</option>
              ))}
            </select>
            {hint(domain)}
          </div>)}
        </div>
        <div className="ar-row ar-divider">
          <div>
            <label htmlFor="archive-auto">自动发布到知识库</label>
            <p>关闭后只抽取正文，需手动导入。</p>
          </div>
          <input id="archive-auto" type="checkbox" role="switch" checked={draft.auto} disabled={locked}
            onChange={e => update(e.target.checked ? { auto: true } : { auto: false, tier: initial.tier })} />
        </div>
        <div className="ar-row">
          <label htmlFor="archive-tier">最低信号等级</label>
          <select id="archive-tier" value={draft.tier} disabled={locked || !draft.auto}
            onChange={e => update({ tier: e.target.value as Fields['tier'] })}>
            {Object.entries(TIER_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      </div>

      <div className="pref-card ar-block">
        <h3><ShieldCheck size={17} aria-hidden="true" />保密与暂缓</h3>
        <div className="ar-field">
          <label htmlFor="archive-secret">按机密处理的理由</label>
          <input id="archive-secret" value={draft.secret} readOnly={conflict} disabled={pending !== null} {...invalid('secret')}
            onChange={e => update({ secret: e.target.value })} />
          {hint('secret') || <p>用顿号分隔。其他命中密级规则的文档按内部文件处理。</p>}
        </div>
        <div className="ar-row ar-divider">
          <div>
            <label htmlFor="archive-meeting">暂缓与会议重复的文档</label>
            <p>正文开头与已导入的会议一致时，跳过该文档。</p>
          </div>
          <input id="archive-meeting" type="checkbox" role="switch" disabled={locked} checked={draft.meeting}
            onChange={e => update({ meeting: e.target.checked })} />
        </div>
        <div className="ar-field">
          <label htmlFor="archive-holds">暂缓名单 <span>{settings.holds.length} 份</span></label>
          <textarea id="archive-holds" rows={3} spellCheck={false} value={draft.holds}
            readOnly={conflict} disabled={pending !== null} {...invalid('holds')}
            onChange={e => update({ holds: e.target.value })} />
          {hint('holds') || <p>每行一个 64 位文件指纹，空格后可加备注。名单内的文档不会导入。</p>}
        </div>
      </div>

      <div className="pref-card ar-block">
        <h3><Clock3 size={17} aria-hidden="true" />抽取与分析</h3>
        <div>
          <div className="ar-row">
            <label htmlFor="archive-interval">抽取间隔（分钟）</label>
            <input id="archive-interval" type="number" inputMode="numeric" min={15} max={1440} step={1}
              readOnly={conflict} disabled={pending !== null} value={draft.interval} {...invalid('interval')}
              onChange={e => update({ interval: e.target.value })} />
          </div>
          {hint('interval')}
        </div>
        <div className="ar-row ar-divider">
          <div>
            <label htmlFor="archive-enrich">每日文档分析</label>
            <p>核查事实，整理专家观点、共识与分歧。</p>
          </div>
          <input id="archive-enrich" type="checkbox" role="switch" checked={draft.enrich} disabled={locked}
            onChange={e => update(e.target.checked ? { enrich: true } : { enrich: false, at: initial.at, max: initial.max })} />
        </div>
        <div className="ar-sources">
          <div className="ar-field">
            <label htmlFor="archive-enrich-at">分析时间</label>
            <input id="archive-enrich-at" type="time" disabled={locked || !draft.enrich} value={draft.at}
              {...invalid('at')} onChange={e => update({ at: e.target.value })} />
            {hint('at')}
          </div>
          <div className="ar-field">
            <label htmlFor="archive-max">每次最多分析份数</label>
            <input id="archive-max" type="number" inputMode="numeric" min={1} max={1000} step={1}
              readOnly={conflict} disabled={pending !== null || !draft.enrich} value={draft.max} {...invalid('max')}
              onChange={e => update({ max: e.target.value })} />
            {hint('max')}
          </div>
        </div>
        <p>实际执行时间由定时任务控制。更改时间后，还需同步调整任务。</p>
      </div>

      <footer className="pref-card ar-actions">
        {error && <p role="alert">{error}</p>}
        <div className="ar-version">
          <span role="status">{pending === 'load' ? '正在刷新…' : saved ? '已保存' : dirty ? '有未保存的修改' : '当前设置'}</span>
          <p>第 {view.revision} 版 · {new Date(view.updatedAt).toLocaleString('zh-CN')}
            {view.updatedBy && ' · ' + view.updatedBy}</p>
        </div>
        <div className="ar-controls">
          <button type="button" className="pref-button" disabled={pending !== null || (!dirty && !conflict)}
            onClick={conflict ? load : discard}>{conflict ? '放弃修改并刷新' : '放弃修改'}</button>
          <button type="button" className="pref-button is-primary" disabled={!canSave} onClick={save}>
            {pending === 'save' ? '保存中…' : '保存'}
          </button>
        </div>
      </footer>
    </section>
  );
}
