// webapp/src/apps/knowledge/KnowledgeNavBar.tsx
// App 2 知识应用顶部统一导航条（连接 A3.2–A3.6 全部页面）
import { Link, useLocation } from 'react-router-dom';

const NAV_ITEMS = [
  { to: '/knowledge/graph', label: '图谱树' },
  { to: '/knowledge/storylines', label: '故事线' },
  { to: '/knowledge/pivot', label: '透视矩阵' },
  { to: '/knowledge/timeline', label: '时间轴' },
  { to: '/knowledge/documents', label: '文档节点' },
  { to: '/knowledge/routes', label: '概念路由' },
  { to: '/knowledge/ingest', label: '入库进度' },
  { to: '/knowledge/runs', label: '运行状况' },
  { to: '/knowledge/qc', label: '质检卡' },
] as const;

export function KnowledgeNavBar() {
  const { pathname } = useLocation();
  return (
    <nav
      aria-label="知识库视图导航"
      style={{
        display: 'flex',
        gap: 6,
        flexWrap: 'wrap',
        paddingBottom: 12,
        marginBottom: 16,
        borderBottom: '1px solid #e5e7eb',
      }}
    >
      {NAV_ITEMS.map((item) => {
        const active = pathname === item.to || pathname.startsWith(`${item.to}/`);
        return (
          <Link
            key={item.to}
            to={item.to}
            style={{
              padding: '5px 11px',
              borderRadius: 6,
              fontSize: 13,
              textDecoration: 'none',
              border: active ? '1px solid #2563eb' : '1px solid transparent',
              background: active ? '#eff6ff' : 'transparent',
              color: active ? '#1d4ed8' : '#4b5563',
              fontWeight: active ? 600 : 400,
            }}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
