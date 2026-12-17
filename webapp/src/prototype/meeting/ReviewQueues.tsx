import { useCallback, useState } from 'react';
import { meetingNotesApi as api } from '../../api/meetingNotes';
import { useRead } from '../../apps/knowledge/useKnowledgeRead';
import { CandidateReview } from './CandidateReview';
import { SuggestionReview } from './SuggestionReview';
import './libraryReview.css';

function NewGroups({ onChange }: { onChange: () => void }) {
  const [notice, report] = useState('');
  const [revision, reload] = useState(0);
  const result = useRead(
    useCallback(
      async (signal: AbortSignal) => {
        const [project, client] = await Promise.all([
          api.replacementScopes('project', signal),
          api.replacementScopes('client', signal),
        ]);
        return { project: project.items, client: client.items };
      },
      [revision],
    ),
  );
  if (!result?.data)
    return result?.error ? (
      <p role="alert">
        分组目录不可用。<button onClick={() => reload((n) => n + 1)}>重试</button>
      </p>
    ) : (
      <p>正在读取分组…</p>
    );
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      <CandidateReview
        scopes={result.data}
        onChange={(msg) => {
          report(msg);
          reload((n) => n + 1);
          onChange();
        }}
      />
    </>
  );
}
export function ReviewQueues({ tab, onChange }: { tab: 'bulk' | 'new'; onChange: () => void }) {
  return (
    <div className="library-review">
      {tab === 'bulk' ? (
        <>
          <p>与「按会议」共用待审建议。一场会议可以有多条建议，条数和场数分别统计。</p>
          <SuggestionReview onChange={onChange} />
        </>
      ) : (
        <>
          <p>核对尚未建组的名称，可新建分组或登记为已有分组的别名。已归属其他项目的会议会跳过。</p>
          <NewGroups onChange={onChange} />
        </>
      )}
    </div>
  );
}
