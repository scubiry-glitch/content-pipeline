import { useState } from 'react';
import { Link } from 'react-router-dom';
import { knowledgeRequest } from './knowledgeApi';
import { useBoard, tierLabel, type BoardContext } from './OperationsControls';
import { Pending } from './useKnowledgeRead';
import { nodeLink } from '../../shared/appLinks';

type Group = 'decisions' | 'goals' | 'agreements' | 'divergences' | 'tensions';
type Evidence = {
  id: number;
  field: string;
  location: string;
  text: string;
  parties?: string[];
  positions?: { stance: string; holders: string[] }[];
  intensity?: string;
};
type Analysis = {
  score5: number | null;
  signalTier: string | null;
  scoreSource: string;
  distilledSummary: string;
  jobStatus: string;
  refs: Record<Group | 'summary', number[]>;
  evidence: Evidence[];
  relatedDocuments: { id: string; title: string; sharedTerms: string[] }[];
};
const labels: Record<Group, string> = {
  decisions: '决策',
  goals: '目标',
  agreements: '共识',
  divergences: '分歧',
  tensions: '张力',
};
const statuses: Record<string, string> = {
  disabled: '当前工作区已关闭模型分析',
  limited: '今日模型配额已用完',
  failed: '模型分析失败，已显示原文摘录',
  changed: '来源已更新，已显示最新摘录',
  cached: '已读取缓存分析',
  empty: '暂无可分析的摘录',
  in_flight: '分析进行中',
  generated: '已生成分析',
};
function Result({ ctx, id }: { ctx: BoardContext; id: string }) {
  const q = new URLSearchParams({ workspaceId: ctx.workspaceId });
  if (ctx.scopeId) q.set('scopeId', ctx.scopeId);
  const url = '/content-library/discussions/' + encodeURIComponent(id) + '/evidence-analysis?' + q;
  const read = useBoard<Analysis>(url);
  const [generated, setGenerated] = useState<Analysis>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function generate() {
    setBusy(true);
    setError('');
    try {
      setGenerated(await knowledgeRequest<Analysis>(url, 'POST'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  if (error) return <p role="alert">{error}</p>;
  const data = generated ?? read?.data;
  if (!data) return <Pending error={read?.error} />;
  const entries = new Map(data.evidence.map((e) => [e.id, e]));
  function excerpts(ids: number[]) {
    return ids
      .map((id) => entries.get(id))
      .filter((v): v is Evidence => !!v)
      .map((e) => (
        <blockquote key={e.id}>
          {e.text}
          {!!e.parties?.length && <p>参与方 · {e.parties.join('、')}</p>}
          {e.positions?.map((p, i) => (
            <p key={i}>
              {p.stance} · {p.holders.join('、')}
            </p>
          ))}
          {e.intensity && <p>强度 · {e.intensity}</p>}
          <footer>
            [{e.id}] {e.field} · {e.location}
          </footer>
        </blockquote>
      ));
  }
  return (
    <>
      <p>
        评分 {data.score5 ?? '待评'} · {tierLabel(data.signalTier)} ·{' '}
        {
          ({ rule: '规则评分', stored: '已有评分', model: '模型评分' } as Record<string, string>)[
            data.scoreSource
          ]
        }
      </p>
      <p>{data.distilledSummary || '暂无讨论摘录'}</p>
      {excerpts(data.refs.summary)}
      {(Object.keys(labels) as Group[]).map((k) => (
        <div key={k}>
          <h3>{labels[k]}</h3>
          {data.refs[k]?.length ? excerpts(data.refs[k]) : <p>暂无摘录</p>}
        </div>
      ))}
      <h3>相关文档</h3>
      {data.relatedDocuments.length ? (
        <ul>
          {data.relatedDocuments.map((doc) => (
            <li key={doc.id}>
              <Link to={nodeLink(doc.id, 'document', ctx.scopeId)}>{doc.title}</Link> ·{' '}
              {doc.sharedTerms.join('、')}
            </li>
          ))}
        </ul>
      ) : (
        <p>暂无匹配文档</p>
      )}
      <button aria-label="生成深挖分析" onClick={generate} disabled={busy || !data.evidence.length}>
        生成深挖分析
      </button>
      <p role="status">{busy ? '正在分析…' : statuses[data.jobStatus]}</p>
    </>
  );
}
export function DiscussionAnalysis({ ctx, id }: { ctx: BoardContext; id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="story-topic">
      <h2>讨论深挖</h2>
      <button aria-label="查看讨论深挖" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '收起讨论深挖' : '查看讨论深挖'}
      </button>
      {open && <Result ctx={ctx} id={id} />}
    </section>
  );
}
