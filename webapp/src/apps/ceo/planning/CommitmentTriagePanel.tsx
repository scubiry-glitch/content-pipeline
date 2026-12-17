import { CommitmentTrace } from '../../../shared/CommitmentTrace';
// 规划台 · 承诺清理：逾期未结 / 久无截止日，一键 完成 · 延期 · 取消
// 写回走 PATCH /api/v1/commitments/:id/status（human 关系边，重跑分析不会覆盖）

import { useCallback, useEffect, useState } from 'react';
import { ceoPlanningApi, type CommitmentManualStatus, type CommitmentTriage, type TriageCommitment } from './planningApi';

type Tab = 'overdue' | 'noDue';

function addDays(day: string, n: number): string {
  const d = new Date(day + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

export function CommitmentTriagePanel({ scopeId, today, onChanged }: {
  scopeId: string | null; today: string; onChanged?: () => void;
}) {
  const [data, setData] = useState<CommitmentTriage | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('overdue');
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchNotice, setBatchNotice] = useState('');
  const [candidateIds, setCandidateIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      setError('');
      setData(await ceoPlanningApi.getCommitmentTriage({ scopeId, limit: 15 }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '承诺清理队列加载失败');
    }
  }, [scopeId]);

  useEffect(() => { void load(); }, [load]);

  const handled = useCallback((id: string, closed: boolean) => {
    setData(prev => {
      if (!prev) return prev;
      const inOverdue = prev.overdue.some(c => c.id === id);
      return {
        counts: {
          ...prev.counts,
          overdue: prev.counts.overdue - (inOverdue ? 1 : 0),
          noDue: prev.counts.noDue - (inOverdue ? 0 : 1),
          closed7d: prev.counts.closed7d + (closed ? 1 : 0),
        },
        overdue: prev.overdue.filter(c => c.id !== id),
        noDue: prev.noDue.filter(c => c.id !== id),
      };
    });
    onChanged?.();
  }, [onChanged]);

  async function reviewHistory(confirmedIds?: string[]) {
    setBatchBusy(true);
    setCandidateIds([]);
    setBatchNotice('');
    try {
      const result = await ceoPlanningApi.batchTriageCommitments({
        mode: 'archive_placeholder_owners', olderThanDays: 90, scopeId, limit: 100,
        dryRun: !confirmedIds, candidateIds: confirmedIds,
      });
      if (confirmedIds) {
        setBatchNotice(`已归档 ${result.updated} 条历史承诺。`);
        await load();
        onChanged?.();
      } else {
        const ids = result.candidateIds ?? [];
        setCandidateIds(ids);
        setBatchNotice(ids.length
          ? `本批 ${ids.length} 条承诺已超过 90 天，均无具名负责人和截止日。确认后将移出在途清单。`
          : '没有符合清账条件的历史承诺。');
      }
    } catch (err) {
      setBatchNotice(err instanceof Error ? err.message : '历史清账失败，请重试');
    } finally {
      setBatchBusy(false);
    }
  }

  if (error) return <section className="planning-agenda commitment-triage"><h2>承诺清理</h2><span role="alert">{error}</span></section>;
  if (!data) return <section className="planning-agenda commitment-triage"><h2>承诺清理</h2><p className="triage-muted">加载中…</p></section>;

  const list = tab === 'overdue' ? data.overdue : data.noDue;
  return <section className="planning-agenda commitment-triage">
    <h2>承诺清理</h2>
    <p className="triage-muted">
      未结 {data.counts.openTotal} 条 · 逾期 {data.counts.overdue} · 久无截止日 {data.counts.noDue} · 无主 {data.counts.unowned} · 近 7 天办结 {data.counts.closed7d}
    </p>
    <div className="plan-controls triage-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'overdue'} onClick={() => setTab('overdue')}>逾期未结（{data.counts.overdue}）</button>
      <button type="button" role="tab" aria-selected={tab === 'noDue'} onClick={() => setTab('noDue')}>超 30 天无截止日（{data.counts.noDue}）</button>
      {tab === 'noDue' && data.counts.noDue > 0 && (
        <button
          type="button"
          disabled={batchBusy}
          onClick={async () => {
            setBatchBusy(true);
            setBatchNotice('');
            try {
              const res = await ceoPlanningApi.batchTriageCommitments({
                mode: 'archive_stale_undated',
                olderThanDays: 60,
                scopeId,
                limit: 100,
              });
              setBatchNotice(res.updated > 0 ? `已批量归档 ${res.updated} 条超 60 天无截止日承诺` : '没有超 60 天无截止日的待清理条目');
              await load();
              onChanged?.();
            } catch (err) {
              setBatchNotice(err instanceof Error ? err.message : '批量清理失败');
            } finally {
              setBatchBusy(false);
            }
          }}
        >
          {batchBusy ? '批量清理中…' : '一键归档 60 天前无死线（最多 100 条）'}
        </button>
      )}

    </div>
    {data.counts.unowned > 0 && <div className="plan-controls">
      <button type="button" disabled={batchBusy} onClick={() => void reviewHistory()}>
        {batchBusy ? '处理中…' : '预览历史清账'}
      </button>
      {candidateIds.length > 0 && <>
        <button type="button" disabled={batchBusy} onClick={() => void reviewHistory(candidateIds)}>确认归档这 {candidateIds.length} 条</button>
        <button type="button" disabled={batchBusy} onClick={() => { setCandidateIds([]); setBatchNotice(''); }}>取消</button>
      </>}
    </div>}
    {batchNotice && <p className="triage-muted" role="status">{batchNotice}</p>}
    {list.length === 0
      ? <p className="triage-muted">这一栏已清空 ✓</p>
      : <ul className="plan-group">{list.map(c => <TriageRow scopeId={scopeId} key={c.id} item={c} today={today} tab={tab} onDone={handled} />)}</ul>}
    {list.length > 0 && <p className="triage-muted">每次显示最新 15 条，处理完自动补位（刷新）。</p>}
  </section>;
}

function TriageRow({ item, today, tab, onDone, scopeId }: {
  scopeId?: string | null;
  item: TriageCommitment; today: string; tab: Tab; onDone: (id: string, closed: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [due, setDue] = useState(addDays(today, 7));

  async function act(status: CommitmentManualStatus, newDue?: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await ceoPlanningApi.setCommitmentStatus(item.id, { status, ...(newDue && { newDue }) });
      onDone(item.id, status === 'done' || status === 'cancelled');
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新失败');
      setBusy(false);
    }
  }

  const meta = [
    item.ownerName || '无负责人',
    item.dueAt ? `截止 ${item.dueAt.slice(0, 10)}` : `创建于 ${item.createdAt?.slice(0, 10) ?? '—'}`,
    item.overdueDays ? `逾期 ${item.overdueDays} 天` : null,
    item.state === 'slipped' ? '已标逾期' : null,
  ].filter(Boolean).join(' · ');

  return <li>
    <div>{item.text}</div>
     {item.meetingId && <CommitmentTrace scopeId={scopeId} id={item.id} meetingId={item.meetingId} />}
    <div className="triage-muted">{meta}</div>
    <div className="plan-controls">
      <button type="button" disabled={busy} onClick={() => void act('done')}>已完成</button>
      <input type="date" aria-label="新截止日" min={today} value={due} disabled={busy} onChange={e => setDue(e.target.value)} />
      <button type="button" disabled={busy || !due} onClick={() => void act('on_track', due)}>{tab === 'overdue' ? '延期到此日' : '设截止日'}</button>
      <button type="button" disabled={busy} onClick={() => void act('cancelled')}>不做了</button>
    </div>
    {error && <span role="alert">{error}</span>}
  </li>;
}
