// PopularAssets.tsx
// v3.0.2: 热门素材Top10页面

import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { assetUsageService } from '../services/assetUsageService';
import type { PopularAsset } from '../api/client';
import './RSSSources.css';
import './PopularAssets.css';

export function PopularAssets() {
  const [popularAssets, setPopularAssets] = useState<PopularAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadPopularAssets();
  }, []);

  const loadPopularAssets = async () => {
    setLoading(true);
    setError(null);
    try {
      const assets = await assetUsageService.getPopularAssets(10);
      setPopularAssets(assets);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  };

  const getAssetTypeLabel = (type?: string) => {
    switch (type) {
      case 'report': return '报告';
      case 'data': return '数据';
      case 'quote': return '引文';
      case 'news': return '新闻';
      default: return '素材';
    }
  };

  if (loading) {
    return (
      <div className="popular-assets loading">
        <div className="loading-spinner">正在读取热门素材…</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="popular-assets error">
        <div className="error-message">{error}</div>
        <button className="btn btn-primary" onClick={loadPopularAssets}>
          重试
        </button>
      </div>
    );
  }

  return (
    <div className="popular-assets">
      <div className="page-header">
        <h1>热门素材</h1>
        <p className="subtitle">按引用次数展示前 10 项</p>
      </div>

      {popularAssets.length === 0 ? (
        <div className="empty-state">

          <div className="empty-title">暂无热门素材</div>
          <p>引用素材后，这里会显示使用排行。</p>
        </div>
      ) : (
        <div className="popular-list">
          {popularAssets.map((item, index) => (
            <Link
              key={item.asset.id}
              className={`popular-item rank-${index + 1}`}
              to={`/assets/${item.asset.id}`}
            >
              <div className="rank-badge">
                <span className="rank-number">{index + 1}</span>
              </div>

              <div className="asset-icon">
               <span className="item-type">{getAssetTypeLabel(item.asset.asset_type)}</span>
              </div>

              <div className="asset-info">
                <h3 className="asset-title" title={item.asset.title}>
                  {item.asset.title}
                </h3>
                <div className="asset-meta">
                  <span className="source">{item.asset.source || '未知来源'}</span>
                  {item.asset.tags && item.asset.tags.length > 0 && (
                    <span className="tags">
                      {item.asset.tags.slice(0, 3).map(tag => (
                        <span key={tag} className="tag">#{tag}</span>
                      ))}
                    </span>
                  )}
                </div>
              </div>

              <div className="usage-stats">
                <div className="stat quote-count">
                  <span className="stat-value">{item.quoteCount}</span>
                  <span className="stat-label">次引用</span>
                </div>
                <div className="stat last-used">
                  <span className="stat-value">
                    {item.lastUsedAt
                      ? new Date(item.lastUsedAt).toLocaleDateString()
                      : '--'}
                  </span>
                  <span className="stat-label">最后使用</span>
                </div>
              </div>

            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export default PopularAssets;
