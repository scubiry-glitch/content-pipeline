import { useEffect, useRef, useState } from 'react';
import './people-review.css';
import { meetingNotesApi, type MergeCandidate } from '../../api/meetingNotes';

const STATUS_FILTERS = [
  { value: 'pending', label: '待复核' },
  { value: 'approved', label: '已合并' },
  { value: 'rejected', label: '已拒绝' },
  { value: 'all', label: '全部' },
];

const ENTITY_TYPES: Record<string, string> = {
  person: '人物', company: '公司', organization: '组织', org: '组织', concept: '概念',
  product: '产品', project: '项目', event: '事件', location: '地点', topic: '议题',
};

export function EntityMergeReview() {
  const [items, setItems] = useState<MergeCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('pending');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [loadFailed, setLoadFailed] = useState(false);
  const request = useRef(0);
  const load = async () => {
    const current = ++request.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const r = await meetingNotesApi.listMergeCandidates({ status, limit: 100 });
      if (request.current !== current) return;
      setItems(r.items || []);
    } catch {
      if (request.current === current) setLoadFailed(true);
    } finally {
      if (request.current === current) setLoading(false);
    }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [status]);

  const onApprove = async (row: MergeCandidate) => {
    if (row.entityType === 'person') return; // person 禁审批
    if (!confirm(`合并「${row.sourceName ?? row.sourceEntityId}」→「${row.targetName ?? row.targetEntityId}」？此操作不可逆。`)) return;
    setBusyId(row.id);
    try {
      await meetingNotesApi.approveMergeCandidate(row.id);
      await load();
    } catch (e: any) {
      if (e?.code === 'PERSON_MERGE_MANUAL') alert('人物合并请前往「人物去重」人工复核。');
      else alert(e?.message || '合并失败');
    } finally {
      setBusyId(null);
    }
  };

  const onReject = async (row: MergeCandidate) => {
    if (!confirm(`拒绝该合并候选？`)) return;
    setBusyId(row.id);
    try {
      await meetingNotesApi.rejectMergeCandidate(row.id);
      await load();
    } catch (e: any) {
      alert(e?.message || '拒绝失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="mn-people-review">
      <header>
        <h1>实体合并复核</h1>
        <p>核对相似的实体，确认保留哪一条。实体合并后无法撤销。人物请前往<a href="/meeting/review/people-dedupe">人物去重</a>处理。</p>
        <select aria-label="合并状态" disabled={!!busyId} value={status} onChange={e => setStatus(e.target.value)}>
          {STATUS_FILTERS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
      </header>
      {loading ? <p role="status" className="mn-state">正在读取合并记录…</p>
        : loadFailed ? <p role="alert" className="mn-state">合并记录读取失败。<button onClick={load}>重试</button></p>
        : !items.length ? <p role="status" className="mn-state">{status === 'pending' ? '暂无待复核的实体' : '没有符合条件的合并记录'}</p>
        : <div className="mn-review-table">
          <table>
            <thead><tr><th>保留</th><th>并入后删除</th><th>类型</th><th>相似度</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>
              {items.map(it => (
                <tr key={it.id}>
                  <td data-label="保留">{it.targetName ?? it.targetEntityId}</td>
                  <td data-label="并入后删除">{it.sourceName ?? it.sourceEntityId}</td>
                  <td data-label="类型">{ENTITY_TYPES[it.entityType] ?? '其他'}</td>
                  <td data-label="相似度">{(it.similarity * 100).toFixed(1)}%</td>
                  <td data-label="状态">{STATUS_FILTERS.find(option => option.value === it.status)?.label ?? '未知'}</td>
                  <td className="mn-review-actions">{it.status === 'pending' && (
                    <div className="mn-row">
                      {it.entityType === 'person'
                        ? <a href="/meeting/review/people-dedupe">前往人物去重</a>
                        : <button className="mn-primary" disabled={!!busyId} onClick={() => onApprove(it)}>合并</button>}
                      <button disabled={!!busyId} onClick={() => onReject(it)}>拒绝</button>
                    </div>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
    </section>
  );
}
