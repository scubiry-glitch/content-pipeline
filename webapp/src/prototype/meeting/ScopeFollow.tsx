import { LedgerHistory, changes } from '../../shared/LedgerHistory';
import { Subject } from './SubjectHistory';
import { useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { meetingNotesApi as api } from '../../api/meetingNotes';
import type { FollowData, Clarification, SubjectKind, Impact } from '../../api/scopeFollow';
import { LedgerTrace } from '../../shared/CommitmentTrace';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import { useRead } from '../../apps/knowledge/useKnowledgeRead';

const names = (rows: Impact['items'][number]['current']) =>
  rows.map((r) => r.rank + '. ' + r.name + ' (' + r.score + ')').join('、') || '无';
function Preview({ id }: { id: string }) {
  const [revision, reload] = useState(0);
  const read = useRead(useCallback((signal: AbortSignal) => api.scopeImpact(id, signal), [id, revision]));
  const result = read?.data?.data;
  if (!result)
    return read?.error ? (
      <p role="alert">
        预览失败。<button onClick={() => reload(revision + 1)}>重试</button>
      </p>
    ) : (
      <p>正在计算…</p>
    );
  return (
    <div>
      {result.state === 'not_computed' ? (
        result.reason === 'superseded' ? (
          '原决定已失效，未计算。'
        ) : (
          '当前策略暂停或超出试点范围，未计算。'
        )
      ) : (
        <p>
          {result.state === 'empty' ? '没有候选变化' : '只读比较，不会改动会议'} ·{' '}
          {result.computedAt && new Date(result.computedAt).toLocaleString()}
        </p>
      )}
      {result.items.map((i) => (
        <p key={i.meetingId}>
          <Link to={meetingTranscriptTurnLink(i.meetingId)}>{i.title || '原会'}</Link>
          {i.skipped &&
            ' · 跳过：' + { locked: '人工确认或已锁定', bound: '已有归属', deferred: '已暂缓' }[i.skipped]}
          {i.conflicts.length > 0 &&
            ' · ' + i.conflicts.map((c) => (c === 'EXCLUDED' ? '已排除的候选' : '项目冲突')).join('、')}
          <br />
          不计此决定：{names(i.without)}
          <br />
          当前：{names(i.current)}
        </p>
      ))}
    </div>
  );
}
function Editor({
  data,
  decision,
  item,
  refresh,
}: {
  data: FollowData;
  decision: string;
  item: FollowData['items'][number];
  refresh: () => void;
}) {
  const history = data.notes.filter(
    (n) => n.decisionId === decision && n.request.itemId === item.id && n.request.itemKind === item.kind,
  );
  const current = history[0]?.request;
  const saved = current?.action === 'save' ? current : undefined;
  const base = { itemKind: item.kind, itemId: item.id, version: history[0]?.version ?? 0 };
  const [busy, setBusy] = useState(false);
  const [warning, warn] = useState('');
  const [retry, setRetry] = useState<{ body: Clarification; key: string }>();
  async function send(body: Clarification, key: string = crypto.randomUUID()) {
    if (busy) return;
    setBusy(true);
    try {
      await api.clarifyScope(decision, body, key);
      refresh();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (!status || status >= 500) {
        setRetry({ body, key });
        warn('提交结果未知，请重试原操作或重新读取。');
      } else warn(status === 409 ? '记录已变化，请重新读取。' : '无法保存，请核对权限、事项与机构。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {history.length > 0 && (
        <details>
          <summary>修改记录（{history.length}）</summary>
          {history.map((n) => (
            <p key={n.id}>
              v{n.version} · {new Date(n.createdAt).toLocaleString()} ·{' '}
              {n.request.action === 'withdraw' ? '已撤回' : n.request.boundary + ' · ' + n.request.note}
            </p>
          ))}
        </details>
      )}
      {data.writable && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fields = new FormData(e.currentTarget);
            const value = (name: string) => String(fields.get(name) || '').trim();
            const utc = (name: string) => (value(name) ? new Date(value(name) + 'Z').toISOString() : undefined);
            const validFrom = utc('validFrom'),
              validUntil = utc('validUntil');
            if (validFrom && validUntil && validFrom >= validUntil) {
              warn('有效结束时间必须晚于开始时间。');
              return;
            }
            void send({
              ...base,
              action: 'save',
              boundary: value('boundary'),
              note: value('note'),
              validFrom,
              validUntil,
              handoverAt: utc('handoverAt'),
              commissionerId: value('commissionerId') || undefined,
              executorId: value('executorId') || undefined,
            });
          }}
        >
          <fieldset disabled={busy || !!retry}>
            <legend>仅适用于本事项，不更改履约状态</legend>
            <label>
              适用边界
              <input required name="boundary" maxLength={200} defaultValue={saved?.boundary} />
            </label>
            <label>
              人工澄清
              <textarea required name="note" maxLength={1200} defaultValue={saved?.note} />
            </label>
            {(['validFrom', 'validUntil', 'handoverAt'] as const).map((field) => (
              <label key={field}>
                {{ validFrom: '有效开始', validUntil: '有效结束', handoverAt: '交接时间' }[field]}（UTC，可选）
                <input
                  type="datetime-local"
                  name={field}
                  step="any"
                  defaultValue={saved?.[field] && new Date(saved[field]).toISOString().slice(0, -1)}
                />
              </label>
            ))}
            {(['commissionerId', 'executorId'] as const).map((field) => (
              <label key={field}>
                {field === 'commissionerId' ? '委托方' : '执行方'}
                <select name={field} defaultValue={saved?.[field] ?? ''}>
                  <option value="">未指定</option>
                  {data.organizations.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <button type="submit">{saved ? '保存更正' : '保存澄清'}</button>
            {saved && (
              <button type="button" onClick={() => void send({ ...base, action: 'withdraw' })}>
                撤回澄清
              </button>
            )}
          </fieldset>
        </form>
      )}
      {warning && (
        <p role="alert">
          {warning}
          {retry && (
            <button disabled={busy} onClick={() => void send(retry.body, retry.key)}>
              重试原操作
            </button>
          )}
          <button onClick={refresh}>重新读取</button>
        </p>
      )}
    </>
  );
}

function Transfer({
  id,
  from,
  meeting,
  people,
  refresh,
}: {
  id: string;
  from: string;
  meeting: string;
  people: FollowData['people'];
  refresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, warn] = useState('');
  const choices = people.filter((p) => p.id !== from);
  if (!choices.length) return null;
  return (
    <details>
      <summary>记录已确认的移交</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          const to = String(fields.get('owner'));
          const effective = new Date(String(fields.get('time'))).toISOString();
          setBusy(true);
          try {
            await api.handover(
              id,
              { action: 'transfer', from, to, meetingId: meeting, effective },
              crypto.randomUUID(),
            );
            window.dispatchEvent(new Event('mn-scope-changed'));
            refresh();
          } catch {
            warn('请重新读取，核对负责人、移交时间和权限。');
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          接手人{' '}
          <select name="owner" required defaultValue="">
            <option value="">选择已确认的参会人</option>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          生效时间（本地） <input type="datetime-local" name="time" required />
        </label>
        <button disabled={busy || !!error} type="submit">
          确认移交
        </button>
        {error && (
          <span role="alert">
            {error}
            <button type="button" onClick={refresh}>
              重新读取
            </button>
          </span>
        )}
      </form>
    </details>
  );
}

function FollowRead({ id }: { id: string }) {
  const [revision, reload] = useState(0);
  const [subject, choose] = useState<{ id: string; kind: SubjectKind }>();
  const [preview, show] = useState('');
  const [decision, select] = useState('');
  const read = useRead(useCallback((signal: AbortSignal) => api.scopeFollowUp(id, signal), [id, revision]));
  const data = read?.data?.data;
  function refresh() {
    reload(revision + 1);
    show('');
  }
  if (!data)
    return read?.error ? (
      <p>
        跟进暂不可用。<button onClick={refresh}>重新读取</button>
      </p>
    ) : (
      <p>正在读取…</p>
    );
  return (
    <div className="sr-follow">
      <h4>主体履历 · <Link to={'/meeting/subjects'+(subject?'?'+new URLSearchParams(subject):'')}>打开完整目录</Link></h4>
      {(['person', 'project', 'organization'] as const).map((kind) => {
        const choices = kind === 'person' ? data.people : kind === 'project' ? data.projects : data.organizations;
        return choices.length ? (
          <label key={kind}>
            {{ person: '参会人', project: '项目', organization: '已确认机构' }[kind]}
            <select
              value={subject?.kind === kind ? subject.id : ''}
              onChange={(e) => choose(e.target.value ? { id: e.target.value, kind } : undefined)}
            >
              <option value="">选择主体</option>
              {choices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} · {o.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
        ) : null;
      })}
      {!data.people.length && !data.projects.length && !data.organizations.length && '没有可核实主体'}
      {subject && <Subject {...subject} />}
      <h4>归属决定</h4>
      {!data.decisions.length && '暂无人工归属决定'}
      {data.decisions.map((d) => (
        <section key={d.id}>
          <strong>
            {d.kind === 'project' ? '项目' : '相关方'} · {d.name ?? '已停用'}
          </strong>{' '}
          · {new Date(d.createdAt).toLocaleString()}
          {d.effective ? (
            <>
              <button onClick={() => show(preview === d.id ? '' : d.id)}>
                {preview === d.id ? '收起影响' : '预览影响'}
              </button>
              <button aria-pressed={decision === d.id} onClick={() => select(decision === d.id ? '' : d.id)}>
                {decision === d.id ? '收起澄清' : '查看或补充澄清'}
              </button>
            </>
          ) : (
            ' · 已失效'
          )}
          {preview === d.id && <Preview id={d.id} />}
        </section>
      ))}
      {!!data.reports?.length && <>
        <h4>本场涉及的历史事项</h4>
        <p>已更新 {new Set(data.reports.filter(r=>r.status==='active'&&r.kind==='commitment').map(r=>r.id)).size} 项承诺 · 本场记录 {data.items.filter(i=>i.kind==='commitment').length} 项承诺</p>
        {data.reports.map((r,index)=><section key={r.kind+r.id+r.rel+index}>
          <strong>{r.status==='active'?'已生效':'待核验'} · {changes[r.rel]??r.rel}</strong> {r.text}
          {' '}<Link to={meetingTranscriptTurnLink(id,r.turn??undefined)}>本场依据</Link>
          {' · '}<Link to={meetingTranscriptTurnLink(r.meetingId,r.anchors?.[0])}>原会</Link>
          <LedgerHistory kind={r.kind} id={r.id}/>
          {data.writable&&r.personId&&r.turn&&r.rel==='progresses'&&r.status==='active'
            && !['done','cancelled'].includes(r.state)&&<Transfer id={r.id} from={r.personId} meeting={id} people={data.people} refresh={refresh}/>}
        </section>)}
      </>}
      <h4>本场账本事项</h4>
      {!data.items.length && '暂无可见承诺或决策'}
      {data.items.map((item) => (
        <section key={item.kind + item.id}>
          <LedgerTrace meetingId={id} item={item} references={data.references} />
          {data.decisions.some((d) => d.id === decision && d.effective) && (
            <Editor key={decision} {...{ data, decision, item, refresh }} />
          )}
        </section>
      ))}
    </div>
  );
}
export function ScopeFollow({ id }: { id: string }) {
  const [open, set] = useState(false);
  return (
    <>
      <button aria-expanded={open} onClick={() => set(!open)}>
        {open ? '收起履历与跟进' : '履历与跟进'}
      </button>
      {open && <FollowRead id={id} />}
    </>
  );
}
