// 整合工作台「我是谁」：编辑账号昵称，并把账号绑定到当前工作区花名册里的人物。
// 昵称即 users.name（GET /api/auth/me 的 user.name），保存后由父组件 refresh() 刷新问候语。
import { useEffect, useState } from 'react';
import { accountApi } from '../../../api/account';
import { meetingNotesApi } from '../../../api/meetingNotes';

export interface BoundPerson {
  personId: string;
  canonicalName: string;
  aliases: string[];
}
interface SearchItem {
  id: string;
  canonicalName: string;
  aliases: string[];
  role: string | null;
  org: string | null;
}

const SEARCH_DEBOUNCE_MS = 250;
const errorText = (e: unknown) => String((e as { message?: string })?.message ?? e);

export function ProfileEditor({ name, onClose, onSaved }: { name: string; onClose(): void; onSaved(): void }) {
  const [nickname, setNickname] = useState(name);
  const [binding, setBinding] = useState<BoundPerson | null | undefined>(undefined);
  // 待保存的绑定变更；null 表示不改，person=null 表示解除
  const [pending, setPending] = useState<{ person: SearchItem | null } | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    meetingNotesApi.getMyPerson().then(r => { if (alive) setBinding(r.data); }, e => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const term = query.trim();
    if (!term) { setResults([]); return; }
    let alive = true;
    const timer = setTimeout(() => {
      meetingNotesApi.searchPeople(term).then(r => { if (alive) setResults(r.items); }, e => { if (alive) setError(errorText(e)); });
    }, SEARCH_DEBOUNCE_MS);
    return () => { alive = false; clearTimeout(timer); };
  }, [query]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const next = nickname.trim();
      if (!next) throw new Error('昵称不能为空');
      if (next !== name) await accountApi.updateProfile(next);
      if (pending) await meetingNotesApi.setMyPerson(pending.person?.id ?? null);
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  const current = pending ? pending.person : binding;

  return <div className="desk-profile" role="dialog" aria-label="编辑昵称与花名册人物">
    <div className="desk-profile-title">我是谁</div>
    <label className="desk-profile-field">昵称
      <input aria-label="昵称" value={nickname} maxLength={40} onChange={e => setNickname(e.target.value)} />
    </label>
    <div className="desk-profile-field">花名册人物
      <div className="desk-profile-binding">
        {binding === undefined && !pending ? '正在读取…' : current
          ? <>已绑定 <b>{current.canonicalName}</b>{current.aliases?.length ? <span>（{current.aliases.join('、')}）</span> : null}</>
          : <span className="desk-profile-muted">未绑定{pending ? '，保存后生效' : ''}</span>}
      </div>
      {binding && !pending && <button type="button" className="desk-profile-link" onClick={() => setPending({ person: null })}>解除绑定</button>}
      {pending?.person && <button type="button" className="desk-profile-link" onClick={() => setPending(null)}>撤销更改</button>}
      <input aria-label="搜索花名册" placeholder="搜索花名册里的姓名，选择我在会议中对应的人物" value={query} onChange={e => setQuery(e.target.value)} />
      {query.trim() && <ul className="desk-profile-results" role="listbox" aria-label="匹配的花名册人物">
        {results.length === 0 ? <li className="desk-profile-muted">没有匹配的人物</li> : results.map(p =>
          <li key={p.id}>
            <button type="button" aria-pressed={pending?.person?.id === p.id} onClick={() => setPending({ person: p })}>
              {p.canonicalName}{p.aliases.length ? <span>（{p.aliases.join('、')}）</span> : null}{p.org ? <span className="desk-profile-muted"> · {p.org}</span> : null}
            </button>
          </li>)}
      </ul>}
    </div>
    {error && <div role="alert" className="desk-profile-error">{error}</div>}
    <div className="desk-profile-actions">
      <button type="button" onClick={onClose}>取消</button>
      <button type="button" className="desk-profile-save" disabled={saving} onClick={save}>{saving ? '保存中…' : '保存'}</button>
    </div>
  </div>;
}
