import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { meetingNotesApi } from '../../../api/meetingNotes';
import { meetingDetailLink } from '../../../shared/appLinks';
import './library.css';

interface MeetingRef { id: string; title: string }
interface SearchGroup extends MeetingRef {
  items: Awaited<ReturnType<typeof meetingNotesApi.grepMeeting>>['items'];
}

// 保留逐场串行请求的上限。范围包括组内所有会议，不会先按标题剔除正文命中。
const batch = 12;

export function MeetingSearch({ query, setQuery, meetings }: {
  query: string;
  setQuery: (query: string) => void;
  meetings: MeetingRef[];
}) {
  const sequence = useRef(0);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ groups: SearchGroup[]; failed: number; searched: number } | null>(null);
  useEffect(() => () => { sequence.current++; }, []);

  function reset(value: string) {
    sequence.current++;
    setLoading(false);
    setResult(null);
    setQuery(value);
  }

  async function search() {
    const text = query.trim();
    if (!text || !meetings.length || loading) return;
    const current = ++sequence.current;
    setLoading(true);
    setResult(null);
    const groups: SearchGroup[] = [];
    let failed = 0;
    const targets = meetings.slice(0, batch);
    for (const { id, title } of targets) {
      try {
        const { items } = await meetingNotesApi.grepMeeting(id, text, 8);
        if (items.length) groups.push({ id, title, items });
      } catch {
        failed++;
      }
      if (sequence.current !== current) return;
    }
    setLoading(false);
    setResult({ groups, failed, searched: targets.length });
  }

  return <div className="meeting-search">
    <div role="search" className="meeting-search-field">
      <input type="search" aria-label="搜索会议" value={query}
        placeholder="搜索标题、类型或分组"
        onChange={event => reset(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); void search(); }
          if (event.key === 'Escape') reset('');
        }} />
      <button type="button" onClick={search} disabled={!query.trim() || loading || !meetings.length}>
        {loading ? '搜索中…' : '全文搜索'}
      </button>
    </div>
    {query.trim() && !result && meetings.length > batch &&
      <p className="meeting-search-note">全文搜索限当前范围内最近入库的 {batch} 场，可选择分组缩小范围。</p>}
    {result && <div className="meeting-search-results" role="region" aria-label="全文搜索结果">
      <div className="meeting-search-line">
        <span role="status">全文搜索 · {result.searched === meetings.length ? '共' : '最近'} {result.searched} 场</span>
        <button type="button" onClick={() => reset(query)}>收起结果</button>
      </div>
      {result.failed > 0 && <p role="alert">{result.failed} 场未能完成检索，请重试。</p>}
      {!result.groups.length && !result.failed && <p>没有找到匹配的原文或分析。</p>}
      {result.groups.map(({ id, title, items }) => <div key={id}>
        <Link to={meetingDetailLink(id)}>{title} →</Link>
        {items.map((item, index) => <p key={item.id || index}>{item.person_name && <b>{item.person_name} · </b>}{item.snippet}</p>)}
      </div>)}
    </div>}
  </div>;
}
