import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { meetingNotesApi } from '../../api/meetingNotes';
import { MockBadge, SectionLabel } from './_atoms';
import { useMeetingScope } from './_scopeContext';
import { useForceMock } from './_mockToggle';

const axes: Record<string, string> = { people: '人物', projects: '项目', knowledge: '知识', meta: '会议', tension: '张力', all: '全部维度' };
interface Version { id: string; label: string; date: string }
interface Difference { kind: string; path: string; detail?: string }
const demoVersions = [
  { id: 'v14', label: 'v14', date: '今天 08:03' },
  { id: 'v13', label: 'v13', date: '昨天 07:45' },
];

function format(item: unknown): string {
  return typeof item === 'string' ? item : JSON.stringify(item) ?? '—';
}

// versionStore 返回 { a, b, diff }，旧版接口也可能直接返回差异数组。
function differences(raw: unknown): Difference[] {
  if (!raw || typeof raw !== 'object') throw new Error('版本对比不可用');
  const result = 'diff' in raw ? raw.diff : raw;
  if (!result || typeof result !== 'object') throw new Error('版本对比不可用');
  const diff = result as Record<string, unknown>;
  return [['added', '新增'], ['removed', '移除'], ['changed', '更改']].flatMap(([key, kind]) => {
    const entries = diff[key];
    if (!Array.isArray(entries)) throw new Error('缺少差异记录');
    return entries.map(entry => ({
      kind,
      path: format(entry?.path ?? entry),
      detail: entry?.path && key === 'changed' ? format(entry.before) + ' → ' + format(entry.after) : undefined,
    }));
  });
}

export function GenerationVersions() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('axis') ?? '';
  const axis = Object.hasOwn(axes, requested) ? requested : 'people';
  const demo = useForceMock();
  const scope = useMeetingScope();
  const scopeKind = scope.kindId === 'all' ? 'library' : scope.kindId;
  const scopeId = scope.effectiveScopeId || undefined;
  const [versions, setVersions] = useState<Version[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [rows, setRows] = useState<Difference[] | null>(null);
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [diffFailed, setDiffFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    function show(items: Version[]) {
      if (!active) return;
      setVersions(items);
      setSelected(items.slice(0, 2).map(item => item.id));
      setStatus('ready');
    }
    if (demo) show(demoVersions);
    else meetingNotesApi.listVersions(scopeKind, axis, scopeId)
      .then(({ items }) => show(items.map(item => ({
        id: item.id, label: item.versionLabel || item.version || item.id,
        date: String(item.createdAt ?? '').replace('T', ' ').slice(0, 16),
      }))))
      .catch(() => { if (active) setStatus('error'); });
    return () => { active = false; };
  }, [axis, scopeKind, scopeId, demo, revision]);

  // 接口按创建时间倒序返回版本，比较时始终从旧版本指向新版本。
  const [newer, older] = versions.filter(version => selected.includes(version.id));
  useEffect(() => {
    if (!older || !newer) return;
    if (demo) { setRows([{ kind: '更改', path: '已兑现承诺', detail: '11 → 14' }]); return; }
    let active = true;
    meetingNotesApi.diffVersionsStructured(older.id, newer.id)
      .then(result => { if (active) setRows(differences(result)); })
      .catch(() => { if (active) setDiffFailed(true); });
    return () => { active = false; };
  }, [older, newer, demo]);

  function select(id: string) {
    setRows(null);
    setDiffFailed(false);
    setSelected(previous => previous.includes(id) ? previous.filter(x => x !== id) : [...previous.slice(-1), id]);
  }
  return (
    <div className="gc-stack" style={{ display: 'grid', gridTemplateColumns: 'minmax(230px, 320px) minmax(0, 1fr)', gap: 24 }}>
      <section>
        <SectionLabel>版本列表</SectionLabel>
        {demo && <MockBadge />}
        <p style={{ fontSize: 13, color: 'var(--ink-3)' }}>{scope.label} · 选择两个版本查看差异</p>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 14 }}>
          {Object.entries(axes).map(([id, label]) => (
            <button key={id} aria-pressed={axis === id} onClick={() => {
              const updated = new URLSearchParams(params);
              updated.set('axis', id);
              setParams(updated);
            }} style={{ padding: '5px 9px', borderRadius: 5, border: '1px solid var(--line)', fontSize: 12, cursor: 'pointer',
              color: axis === id ? 'var(--paper)' : 'var(--ink-2)', background: axis === id ? 'var(--ink)' : 'var(--paper)' }}>
              {label}
            </button>
          ))}
        </div>
        {status === 'loading' ? <p role="status">正在读取历史版本…</p>
          : status === 'error' ? <p role="alert">版本读取失败。 <button onClick={() => { setStatus('loading'); setRevision(r => r + 1); }}>重试</button></p>
          : !versions.length ? <p role="status">当前范围暂无{axes[axis]}版本。</p>
          : versions.map(version => {
            const checked = selected.includes(version.id);
            return <label key={version.id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, padding: 10, borderRadius: 6,
              fontSize: 13, overflowWrap: 'anywhere', background: checked ? 'var(--accent-soft)' : 'var(--paper-2)', cursor: 'pointer' }}>
              <input type="checkbox" checked={checked} onChange={() => select(version.id)} />
              <b>{version.label}</b>
              <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--ink-3)' }}>{version.date}</span>
            </label>;
          })}
      </section>
      {older && newer && <section>
        <SectionLabel>版本对比 · {older.label} → {newer.label}</SectionLabel>
        {diffFailed ? <p role="alert">版本差异读取失败。</p> : !rows ? <p role="status">正在对比…</p>
          : !rows.length ? <p role="status">两个版本没有记录差异。</p>
          : rows.map((row, i) => <div key={i} style={{ padding: '14px 0', borderBottom: '1px solid var(--line-2)', fontSize: 13, overflowWrap: 'anywhere' }}>
            <b style={{ marginRight: 12 }}>{row.kind}</b>{row.path}
            {row.detail && <p>{row.detail}</p>}
          </div>)}
      </section>}
    </div>
  );
}
