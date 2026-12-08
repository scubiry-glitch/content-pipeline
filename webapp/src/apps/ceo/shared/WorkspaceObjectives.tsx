import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ceoPlanningApi, type CeoOkrCoverageView } from '../planning/planningApi';

type Objective = CeoOkrCoverageView['objectives'][number];

export function WorkspaceObjectives({ onChoose, existingNames }: {
  onChoose?: (objective: Objective) => void;
  existingNames?: Set<string>;
}) {
  const [result, setResult] = useState<CeoOkrCoverageView | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    ceoPlanningApi.getOkrCoverage(null, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [attempt]);
  if (error) return <p role="alert">工作区目标读取失败。 <button onClick={() => setAttempt(n => n + 1)}>重试</button></p>;
  if (!result) return <p role="status">正在读取工作区目标…</p>;
  return <section className="workspace-objectives" aria-label="工作区已有目标">
    <h3>工作区已有目标</h3>
    <p>{result.summary.totalObjectives} 个目标 · {result.summary.totalKrs} 个关键结果（KR）</p>
    <ul>{result.objectives.map(o => <li key={o.objectiveId}>
      <span>{o.objectiveTitle}</span><small>{o.totalKrs} 个 KR</small>
      {onChoose && (existingNames?.has(o.objectiveTitle.trim().toLocaleLowerCase()) ? <small>已是主线</small> :
        <button type="button" onClick={() => onChoose(o)}>选为主线</button>)}
    </li>)}</ul>
    {!onChoose && <Link to="/ceo/internal/ceo/compass#line-manager">去罗盘设置主线 →</Link>}
  </section>;
}
