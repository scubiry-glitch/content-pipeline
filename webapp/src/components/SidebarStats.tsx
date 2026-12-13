import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { reportsApi } from '../api/client';

export function SidebarStats() {
  const [summary, setSummary] = useState('正在读取研报…');
  const refresh = async () => {
    try {
      const response = await reportsApi.getAll({ limit: 100 });
      const reports = response.items || [];
      const rated = reports.filter(report => report.qualityScore != null);
      const high = rated.filter(report => Number(report.qualityScore) >= 80).length;
      setSummary(reports.length ? '最近 ' + reports.length + ' 份研报' + (rated.length
        ? '，已评分 ' + rated.length + ' 份，80 分及以上占比 ' + Math.round(high / rated.length * 100) + '%'
        : '，暂无评分') : '暂无研报');
    } catch {
      setSummary('研报暂时无法加载');
    }
  };
  useEffect(() => { void refresh(); }, []);
  return (
    <section className="overview-panel">
      <div className="overview-row"><h2>研报与素材</h2><button onClick={refresh}>刷新研报</button></div>
      <p>{summary}</p>
      <nav className="overview-actions" aria-label="素材入口">
        <Link to="/assets/reports">上传研报</Link>
        <Link to="/assets/rss">RSS 素材</Link>
        <Link to="/hot-topics">查看热点</Link>
      </nav>
    </section>
  );
}
