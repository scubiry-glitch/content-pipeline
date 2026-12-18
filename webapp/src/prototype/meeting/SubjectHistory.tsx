import { LedgerHistory } from '../../shared/LedgerHistory';
import { useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { meetingNotesApi as api } from '../../api/meetingNotes';
import { meetingTranscriptTurnLink } from '../../shared/appLinks';
import { useRead } from '../../apps/knowledge/useKnowledgeRead';
import type { SubjectKind } from '../../api/scopeFollow';

export function Subject({ id, kind }: { id: string; kind: SubjectKind }) {
  const [date, setDate] = useState('');
  const read = useRead(
    useCallback(
      (signal: AbortSignal) => api.subjectHistory(id, kind, date ? new Date(date).toISOString() : '', signal),
      [id, kind, date],
    ),
  );
  const data = read?.data?.data;
  return (
    <section>
      <label>
        证据截止时间（本地）
        <input type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      {!data ? (
        read?.error ? (
          '履历不可用'
        ) : (
          '正在读取…'
        )
      ) : (
        <>
          <p>
            {data.name} · 别名：{data.aliases?.join('、') || '无'}
          </p>
          {!data.events.length && '截止该时间没有可核实记录'}
          {data.events.map((e) => (
            <div key={e.meetingId}>
              <Link to={meetingTranscriptTurnLink(e.meetingId)}>
                {e.observedAt.slice(0, 10)} · {e.title}
              </Link>{' '}
              · {e.state === 'confirmed' ? '已确认' : '推断'}
              {e.project && (
                <div>
                  关联项目：{e.project}（{e.projectState === 'confirmed' ? '确认' : '推断'}，
                  {e.projectFrom?.slice(0, 10)} 起）
                </div>
              )}
              {e.related?.map(item=><LedgerHistory key={item.kind+item.id} kind={item.kind} id={item.id}
                scopeId={kind==='project'?id:null} label={'核对当前事项 · '+item.text}/>)}
              {e.roles.map((r) => (
                <span key={r.label}> · 角色推断：{r.label}</span>
              ))}
              {e.notes.map((n) => (
                <p key={n.id}>
                  <Link to={meetingTranscriptTurnLink(e.meetingId, n.anchors[0])}>
                    {n.boundary} · v{n.version}
                  </Link>{' '}
                  · {n.from?.slice(0, 10) ?? '未注明'} 至 {n.until?.slice(0, 10) ?? '未注明'} · 委托方{' '}
                  {n.commissioner ?? '未指定'} · 执行方 {n.executor ?? '未指定'}
                  {n.handoverAt && ' · 交接 ' + new Date(n.handoverAt).toLocaleString()}
                </p>
              ))}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
