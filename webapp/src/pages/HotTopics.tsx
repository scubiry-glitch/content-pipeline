import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Inbox, RefreshCw, Rss } from 'lucide-react';
import { hotTopicsApi, rssSourcesApi, type HotTopic } from '../api/client';
import './HotTopics.css';

const filters = { all: '全部热点', up: '上升', stable: '稳定', down: '下降' } as const;
const sentiments = { positive: '正面', neutral: '中性', negative: '负面' } as const;

export function HotTopics() {
  const [topics, setTopics] = useState<HotTopic[]>([]);
  const [loading, setLoading] = useState(true);
  const [crawling, setCrawling] = useState(false);
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function refresh() {
    setLoading(true);
    setError('');
    try {
      const response = await hotTopicsApi.getAll({ limit: 50 });
      setTopics(response.items || []);
    } catch {
      setError('热点加载失败，请刷新重试。');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function crawl() {
    setCrawling(true);
    setMessage('');
    try {
      await rssSourcesApi.triggerCrawl();
      setMessage('已开始抓取，稍后可刷新查看。');
      await refresh();
    } catch {
      setError('未能开始抓取，请稍后重试。');
    } finally {
      setCrawling(false);
    }
  }

  async function toggleFollow({ id, isFollowed }: HotTopic) {
    try {
      if (isFollowed) await hotTopicsApi.unfollow(id);
      else await hotTopicsApi.follow(id);
      setTopics(items => items.map(t => t.id === id ? { ...t, isFollowed: !isFollowed } : t));
      setError('');
    } catch {
      setError('未能更新关注状态，请稍后重试。');
    }
  }

  const visible = topics.filter(topic => filter === 'all' || topic.trend === filter);
  return (
    <div className="hot-topics">
      <header>
        <h1>热点追踪</h1>
        <button type="button" disabled={loading || crawling} onClick={refresh}><RefreshCw size={15} />刷新</button>
        <button type="button" className="hot-crawl" disabled={loading || crawling} onClick={crawl}>
          <Rss size={15} />{crawling ? '正在抓取' : '立即抓取'}
        </button>
      </header>
      <div className="hot-filters" role="group" aria-label="趋势筛选">
        {(Object.keys(filters) as Array<keyof typeof filters>).map(key => (
          <button type="button" key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}>
            {filters[key]}<small>{key === 'all' ? topics.length : topics.filter(t => t.trend === key).length}</small>
          </button>
        ))}
        <span>正面 {topics.filter(t => t.sentiment === 'positive').length}</span>
      </div>
      {error ? <p role="alert">{error}</p> : message && <p role="status">{message}</p>}
      {loading ? <div className="hot-empty" role="status">正在加载热点…</div> : visible.length === 0 ? (
        !error && <div className="hot-empty"><Inbox size={26} />{topics.length ? '没有符合该趋势的热点' : '暂无热点，可点击“立即抓取”获取最新内容。'}</div>
      ) : (
        <ul>
          {visible.map(topic => (
            <li key={topic.id}>
              <div className="hot-detail">
                <Link to={`/hot-topics/${topic.id}`}>{topic.title}</Link>
                <div>{topic.source} · {new Date(topic.publishedAt || topic.createdAt).toLocaleString('zh-CN')}</div>
              </div>
              <span className="hot-score-label">热度 {topic.hotScore}</span>
              <span data-trend={topic.trend}>{filters[topic.trend]} · {sentiments[topic.sentiment]}</span>
              {topic.sourceUrl && <a href={topic.sourceUrl} target="_blank" rel="noopener noreferrer">原文 <ArrowUpRight size={14} /></a>}
              <button type="button" aria-pressed={!!topic.isFollowed} onClick={() => toggleFollow(topic)}>
                {topic.isFollowed ? '已关注' : '关注'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
