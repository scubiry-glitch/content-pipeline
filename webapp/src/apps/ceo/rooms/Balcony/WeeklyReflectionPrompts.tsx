import { useCallback, useEffect, useState } from 'react';
import { EnqueueRunButton } from '../../shared/EnqueueRunButton';
import { RunProgressPanel } from '../../shared/RunProgressPanel';

type Reflection = { id: string; week_start: string; question: string; prompt: string | null; run_message?: string | null; run_id?: string };

export function WeeklyReflectionPrompts() {
  const [rows, setRows] = useState<Reflection[]>([]);
  const [error, setError] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/ceo/balcony/reflections');
      if (!res.ok) throw new Error();
      setRows((await res.json()).items);
      setError(false);
    } catch { setError(true); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  return <section aria-label="每周反思提示"><h3>每周反思提示</h3>
    {error && <p role="alert">读取失败。 <button onClick={load}>重试</button></p>}
    {rows.map(r => <article key={r.id}><strong>{r.question}</strong><p>{r.prompt || r.run_message || '提示依据当周的会议、决策和承诺生成。'}</p>
      {r.run_id ? <RunProgressPanel key={r.run_id} runId={r.run_id} onCompleted={load} /> :
        <EnqueueRunButton axis="balcony-prompt" endpoint={`/api/v1/ceo/balcony/reflections/${r.id}/prompt`}
          label={r.prompt ? '更新提示' : '生成提示'} productName="每周反思提示" onCompleted={load} />}
    </article>)}
  </section>;
}
