import { graphStatus } from '../../api/subjectIdentity';
import { Fragment, useEffect, useRef, useState } from 'react';
import './people-review.css';
import { Link, useSearchParams } from 'react-router-dom';
import { useIsMobile } from '../../shared/useIsMobile';
import { meetingNotesApi, type PersonRosterRow, type PersonMeeting } from '../../api/meetingNotes';
import { personDossierLink, meetingDetailLink } from '../../shared/appLinks';

const PAGE_SIZE = 50;

const KIND_LABEL: Record<string, string> = {
  person: '真人', role: '角色', topic: '话题', section: '章节',
  metadata: '元数据', placeholder: '占位符', unclear: '待定',
};
export function PeopleRoster() {
  const [params] = useSearchParams();
  const isMobile = useIsMobile();
  const [items, setItems] = useState<PersonRosterRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  // ?q= 预填搜索（来自疑似重复人物页的链接）；带 q 时不限分类，便于找到未分类的重复行
  const initialQ = params.get('q') ?? '';
  const [q, setQ] = useState(initialQ);
  const [submittedQ, setSubmittedQ] = useState(initialQ);
  const [kind, setKind] = useState(initialQ ? 'all' : 'person'); // 默认只看真人
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [meetings, setMeetings] = useState<Record<string, PersonMeeting[] | 'loading' | 'failed'>>({});
  const [roleLabels, setRoleLabels] = useState<Record<string, string[]>>({});
  const [descEdit, setDescEdit] = useState<Record<string, string>>({}); // 描述编辑缓冲
  const [savingDesc, setSavingDesc] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [target, setTarget] = useState<string>('');
  const [preview, setPreview] = useState<null | 'loading' | { aliases: string[]; totalRefs: number; sourceIds: string[] }>(null);
  const [merging, setMerging] = useState(false);
  const [selNames, setSelNames] = useState<Record<string, string>>({}); // 跨页记住已选人名

  const nameOf = (id: string) => selNames[id] ?? items.find((i) => i.id === id)?.canonicalName ?? id.slice(0, 8);

  const [loadFailed, setLoadFailed] = useState(false);
  const request = useRef(0);
  const load = async () => {
    const current = ++request.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const r = await meetingNotesApi.listPeopleRoster({
        q: submittedQ || undefined,
        kind: kind === 'all' ? undefined : kind,
        includeJunk: kind === 'all',
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      });
      if (request.current !== current) return;
      const total = r.total ?? (r.items || []).length;
      const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
      if (page > lastPage) { setPage(lastPage); return; }
      setItems(r.items || []);
      setTotal(total);
    } catch {
      if (request.current === current) setLoadFailed(true);
    } finally {
      if (request.current === current) setLoading(false);
    }
  };
  // 选择跨页/跨过滤保留（不在翻页时清空），支持把不同页的重复人合到一起
  useEffect(() => { setPreview(null); load(); /* eslint-disable-next-line */ }, [page, kind, submittedQ]);
  useEffect(() => { if (!selected.includes(target)) setTarget(selected[0] || ''); /* eslint-disable-next-line */ }, [selected]);

  const toggleSelect = (p: PersonRosterRow) => {
    setPreview(null);
    setSelNames((m) => ({ ...m, [p.id]: p.canonicalName }));
    setSelected((s) => (s.includes(p.id) ? s.filter((x) => x !== p.id) : [...s, p.id]));
  };
  const clearSelection = () => { setSelected([]); setSelNames({}); setPreview(null); };

  const doRename = async (p: PersonRosterRow) => {
    const name = window.prompt(`改名：「${p.canonicalName}」→`, p.canonicalName);
    if (!name || !name.trim() || name.trim() === p.canonicalName) return;
    const newName = name.trim();
    try {
      await meetingNotesApi.renamePerson(p.id, { canonical_name: newName });
      await load();
    } catch (e: any) {
      // 409：已有同名人物 → 多半是同一个人，直接问要不要合并过去
      const conflictId = e?.status === 409 ? e?.body?.conflictPersonId : null;
      if (conflictId) {
        if (confirm(`已存在同名人物「${newName}」。若是同一个人，点“确定”把「${p.canonicalName}」合并到 TA（会议/承诺等归入对方，本记录删除，不可撤销）。`)) {
          try {
            await meetingNotesApi.mergePeople(conflictId, { fromId: p.id });
            setExpandedId(null);
            await load();
          } catch (e2: any) { alert(e2?.message || '合并失败'); }
        }
        return;
      }
      alert(e?.message || '改名失败');
    }
  };

  const doPreview = async () => {
    const sources = selected.filter((id) => id !== target);
    if (!target || sources.length === 0) return;
    setPreview('loading');
    try {
      const rs = await Promise.all(sources.map((s) => meetingNotesApi.mergePeople(target, { fromId: s, dryRun: true })));
      const aliases = Array.from(new Set(rs.flatMap((r) => ('previewMergedAliases' in r ? r.previewMergedAliases : []))));
      const totalRefs = rs.reduce((n, r) => n + ('refs' in r ? r.refs.reduce((a, x) => a + x.n, 0) : 0), 0);
      setPreview({ aliases, totalRefs, sourceIds: sources });
    } catch (e: any) { alert(e?.message || '预览失败'); setPreview(null); }
  };

  const doMerge = async () => {
    const sources = selected.filter((id) => id !== target);
    if (!target || sources.length === 0) return;
    if (!confirm(`确认把 ${sources.map(nameOf).join('、')} 合并进「${nameOf(target)}」？源记录将被删除、其会议/承诺等全部归到保留的人物。此操作不可撤销。`)) return;
    setMerging(true);
    try {
      for (const s of sources) await meetingNotesApi.mergePeople(target, { fromId: s });
      clearSelection(); setExpandedId(null);
      setMeetings((m) => { const c = { ...m }; delete c[target]; return c; });
      await load();
    } catch (e: any) { alert(e?.message || '合并失败'); }
    finally { setMerging(false); }
  };

  const toggle = async (p: PersonRosterRow) => {
    if (expandedId === p.id) { setExpandedId(null); return; }
    setExpandedId(p.id);
    if (!meetings[p.id] || meetings[p.id] === 'failed') {
      setMeetings((m) => ({ ...m, [p.id]: 'loading' }));
      try {
        const r = await meetingNotesApi.getPersonMeetings(p.id);
        setMeetings((m) => ({ ...m, [p.id]: r.meetings || [] }));
        setRoleLabels((m) => ({ ...m, [p.id]: r.roleLabels || [] }));
      } catch {
        setMeetings((m) => ({ ...m, [p.id]: 'failed' }));
      }
    }
    setDescEdit((d) => (p.id in d ? d : { ...d, [p.id]: p.description ?? '' }));
  };

  const removeAlias = async (p: PersonRosterRow, alias: string) => {
    if (!confirm(`从「${p.canonicalName}」删除别名「${alias}」？`)) return;
    try {
      await meetingNotesApi.removePersonAlias(p.id, alias);
      await load();
    } catch (e: any) { alert(e?.message || '删除别名失败'); }
  };

  const deletePerson = async (p: PersonRosterRow) => {
    if (!confirm(`永久删除人物「${p.canonicalName}」？\n其会议 / 承诺等引用会一并清除或置空，各会议中对 TA 的绑定也会解除。此操作不可撤销。`)) return;
    try {
      const r = await meetingNotesApi.deletePerson(p.id);
      const n = Object.values(r.affected).reduce((a, x) => a + x.n, 0);
      setExpandedId(null);
      setSelected((s) => s.filter((x) => x !== p.id));
      setSelNames((m) => { const c = { ...m }; delete c[p.id]; return c; });
      await load();
      alert(`已删除「${p.canonicalName}」${n > 0 ? `，清理 ${n} 条引用` : ''}。`);
    } catch (e: any) { alert(e?.message || '删除失败'); }
  };

  const saveDesc = async (p: PersonRosterRow) => {
    const text = (descEdit[p.id] ?? '').trim();
    if (text === (p.description ?? '')) return;
    setSavingDesc(p.id);
    try {
      await meetingNotesApi.renamePerson(p.id, { description: text });
      await load();
    } catch (e: any) {
      alert(e?.message || '保存描述失败');
    } finally {
      setSavingDesc(null);
    }
  };

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const from = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE + items.length);

  const selectable = !merging && preview !== 'loading';
  const checkbox = (p: PersonRosterRow) => (
    <input type="checkbox" aria-label={'选择' + p.canonicalName} checked={selected.includes(p.id)} disabled={!selectable}
      onClick={e => e.stopPropagation()} onChange={() => toggleSelect(p)} />
  );
  const expand = (p: PersonRosterRow) => (
    <button className="mn-fold" aria-expanded={expandedId === p.id} onClick={e => { e.stopPropagation(); toggle(p); }}>
      {expandedId === p.id ? '▾ ' : '▸ '}<b>{p.canonicalName}</b>
    </button>
  );
  const dossier = (p: PersonRosterRow) => (
    <Link to={personDossierLink(p.id)} onClick={e => e.stopPropagation()} aria-label={'查看' + p.canonicalName + '的档案'}>档案 ↗</Link>
  );
  const detailsBody = (p: PersonRosterRow) => {
    const mtgs = meetings[p.id];
    return (
      <div className="mn-roster-details">
        <div className="mn-row">
          <span className="mn-quiet">标准姓名</span>
          <b>{p.canonicalName}</b>
          {p.identity?.graph && <span className="mn-quiet">{graphStatus(p.identity)}</span>}
          <button onClick={() => doRename(p)}>改名</button>
          <button className="mn-danger" onClick={() => deletePerson(p)}>删除人物</button>
        </div>
        {p.aliases.length > 0 && <div className="mn-row">
          <span className="mn-quiet">别名</span>
          {p.aliases.map(alias => (
            <span key={alias} className="mn-roster-alias">
              {alias}<button aria-label={'删除别名' + alias} onClick={() => removeAlias(p, alias)}>×</button>
            </span>
          ))}
        </div>}
        <div className="mn-row">
          <span className="mn-quiet">角色</span>{p.role || '—'}
          {!!roleLabels[p.id]?.length && <span>会议中提及的角色 · {roleLabels[p.id].join('、')}</span>}
        </div>
        <div className="mn-row">
          <span className="mn-quiet">描述</span>
          <input aria-label="人物描述" value={descEdit[p.id] ?? p.description ?? ''}
            onChange={e => { const next = e.target.value; setDescEdit(d => ({ ...d, [p.id]: next })); }}
            placeholder="职务、背景或备注" style={{ flex: 1, minWidth: 0, maxWidth: 460 }} />
          <button disabled={savingDesc === p.id} onClick={() => saveDesc(p)}>{savingDesc === p.id ? '保存中…' : '保存'}</button>
        </div>
        <div>
          <span className="mn-quiet">关联会议　</span>
          {mtgs === 'loading' ? <span role="status">正在读取会议…</span>
            : mtgs === 'failed' ? <span role="alert">会议读取失败。请重新展开。</span>
            : !mtgs?.length ? <span>暂无关联会议</span>
            : <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {mtgs.map(m => (
                <li key={m.id}>
                  <Link to={meetingDetailLink(m.id)}>{m.title}</Link>
                  {m.date && <span className="mn-quiet"> · {m.date.slice(0, 10)}</span>}
                </li>
              ))}
            </ul>}
        </div>
      </div>
    );
  };

  return (
    <section className="mn-people-review">
      <header>
        <h1>人物花名册</h1>
        <p>按姓名或别名查找人物，展开查看关联会议。勾选多条记录可预览合并。 <Link to="/meeting/subjects">查看主体履历 →</Link></p>
        <form className="mn-roster-filter" onSubmit={e => { e.preventDefault(); setPage(0); setSubmittedQ(q.trim()); }}>
          <select aria-label="人物类别" value={kind} onChange={e => { setPage(0); setKind(e.target.value); }}>
            <option value="person">真人</option>
            <option value="placeholder">占位符</option>
            <option value="unclear">待定</option>
            <option value="all">全部类别</option>
          </select>
          <input type="search" aria-label="姓名或别名" value={q} onChange={e => setQ(e.target.value)} placeholder="姓名或别名" />
          <button type="submit" className="mn-primary">搜索</button>
          {submittedQ && <button type="button" className="mn-clear" onClick={() => { setQ(''); setPage(0); setSubmittedQ(''); }}>清除</button>}
        </form>
      </header>

      {selected.length > 0 && (
        <div className="mn-row mn-selection">
          <b>已选 {selected.length} 人</b>
          {selected.length >= 2 ? <>
            <span>保留人物</span>
            <select aria-label="保留人物" value={target} disabled={!selectable} onChange={e => { setTarget(e.target.value); setPreview(null); }}>
              {selected.map(id => <option key={id} value={id}>{nameOf(id)}</option>)}
            </select>
            <button className="mn-primary" onClick={doPreview} disabled={!selectable}>{preview === 'loading' ? '预览中…' : '预览合并'}</button>
            {preview && preview !== 'loading' && <>
              <span>影响 <b>{preview.totalRefs}</b> 条引用，合并后共 <b>{preview.aliases.length}</b> 个别名。此操作无法撤销。</span>
              <button className="mn-danger" disabled={merging} onClick={doMerge}>{merging ? '合并中…' : '确认合并 ' + preview.sourceIds.length + ' 人'}</button>
            </>}
          </> : <span>再勾选一人可预览合并</span>}
          <button disabled={!selectable} onClick={clearSelection}>取消</button>
        </div>
      )}

      {loading ? <p className="mn-state" role="status">正在读取花名册…</p>
        : loadFailed ? <p className="mn-state" role="alert">花名册读取失败。<button onClick={load}>重试</button></p>
        : !items.length ? <p className="mn-state" role="status">{submittedQ ? '没有匹配的姓名或别名' : '当前类别暂无人物记录'}</p>
        : <>
          <p className="mn-quiet">共 {total} 人{pages > 1 && ' · 第 ' + from + '–' + to + ' 条'}</p>
          {isMobile ? items.map(p => (
            <article key={p.id} className="mn-roster-person" data-selected={selected.includes(p.id)}>
              <div onClick={() => toggle(p)}>
                <div className="mn-row">
                  {checkbox(p)}{expand(p)}
                  <span className="mn-quiet">{KIND_LABEL[p.personKind || ''] || '待定'} · {p.bridged ? '已关联知识实体' : '未关联知识实体'}</span>
                  {dossier(p)}
                </div>
                <div className="mn-quiet">{[p.role, p.org, '别名 ' + p.aliases.length].filter(Boolean).join(' · ')}</div>
              </div>
              {expandedId === p.id && detailsBody(p)}
            </article>
          )) : (
            <div className="mn-roster-table">
              <table>
                <thead><tr><th>选择</th><th>姓名</th><th>类别</th><th>角色</th><th>组织</th><th>别名数</th><th>知识库</th></tr></thead>
                <tbody>
                  {items.map(p => (
                    <Fragment key={p.id}>
                      <tr data-selected={selected.includes(p.id)} onClick={() => toggle(p)} style={{ cursor: 'pointer' }}>
                        <td>{checkbox(p)}</td>
                        <td><div className="mn-row">{expand(p)}{dossier(p)}</div></td>
                        <td>{KIND_LABEL[p.personKind || ''] || '待定'}</td>
                        <td>{p.role || '—'}</td>
                        <td>{p.org || '—'}</td>
                        <td>{p.aliases.length}</td>
                        <td>{p.bridged ? '已关联知识实体' : '未关联知识实体'}</td>
                      </tr>
                      {expandedId === p.id && <tr><td colSpan={7}>{detailsBody(p)}</td></tr>}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && <nav className="mn-row mn-pager" aria-label="花名册分页">
            <button disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>上一页</button>
            <span className="mn-quiet">第 {page + 1} / {pages} 页</span>
            <button disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)}>下一页</button>
          </nav>}
        </>}
    </section>
  );
}
