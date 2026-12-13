// Dashboard 专家洞察组件 - Expert Insights
import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { matchExperts, generateExpertOpinion } from '../services/expertService';
import { hotTopicsApi } from '../api/client';
import type { Expert, ExpertReview } from '../types';
import type { HotTopic } from '../api/client';
import './ExpertInsights.css';

interface TopicWithExperts {
  id: string;
  title: string;
  type: 'trending' | 'new' | 'analysis';
  keyword: string;
  heat: number;
  source: string;
  experts: Expert[];
  previewReview?: ExpertReview;
}

export function ExpertInsights() {
  const navigate = useNavigate();
  const [topics, setTopics] = useState<TopicWithExperts[]>([]);
  const [loading, setLoading] = useState(true);
  // 加载热点话题和匹配专家
  useEffect(() => {
    loadInsights();
  }, []);

  const loadInsights = async () => {
    setLoading(true);

    try {
      // 从 RSS 数据获取实时热点话题
      const response = await hotTopicsApi.getFromRss(3);
      const hotTopics = response.items || [];

      // 如果没有数据，使用默认空数组
      if (hotTopics.length === 0) {
        setTopics([]);
        setLoading(false);
        return;
      }

      // 为每个热点话题匹配专家
      const topicsWithExperts: TopicWithExperts[] = hotTopics.map((topic: HotTopic, index: number) => {
        const matchResult = matchExperts({
          topic: topic.title,
          importance: 0.8,
        });

        const experts = matchResult.seniorExpert
          ? [matchResult.seniorExpert, ...matchResult.domainExperts.slice(0, 2)]
          : matchResult.domainExperts.slice(0, 3);

        // 生成预览观点
        let previewReview: ExpertReview | undefined;
        if (experts.length > 0) {
          const primaryExpert = experts[0];
          previewReview = generateExpertOpinion(
            primaryExpert,
            `关于${topic.title}的深度分析`,
            'draft'
          );
        }

        // 根据热度分数确定类型
        let type: 'trending' | 'new' | 'analysis' = 'analysis';
        if (topic.hotScore >= 80) type = 'trending';
        else if (topic.trend === 'up') type = 'new';

        return {
          id: topic.id || `topic-${index}`,
          title: topic.title,
          type,
          keyword: topic.source || '热点',
          heat: Math.round(topic.hotScore || 70),
          source: topic.source || 'RSS',
          experts,
          previewReview,
        };
      });

      setTopics(topicsWithExperts);
    } catch (error) {
      console.error('Failed to load hot topics:', error);
      setTopics([]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="overview-panel">
      <div className="overview-row">
        <h2>热点与专家观点</h2>
        <button onClick={loadInsights} disabled={loading}>刷新热点</button>
      </div>
      {loading ? <p>正在读取热点…</p> : topics.length === 0 ? <p>暂无热点话题</p> : (
        topics.map(topic => (
          <article key={topic.id} className="overview-insight">
            <strong>{topic.title}</strong>
            <div>{topic.source} · {topic.type === 'trending' ? '热门' : topic.type === 'new' ? '最新' : '深度'}</div>
            {topic.experts.map(expert => (
              <button key={expert.id} title={expert.profile.title} onClick={() => navigate('/hot-topics')}>
                {expert.name}
              </button>
            ))}
            {topic.previewReview && <p>{topic.experts[0]?.name} · {topic.previewReview.opinion.slice(0, 80)}</p>}
          </article>
        ))
      )}
    </section>
  );
}
