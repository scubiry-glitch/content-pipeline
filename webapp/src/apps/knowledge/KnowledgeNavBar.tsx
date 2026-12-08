// webapp/src/apps/knowledge/KnowledgeNavBar.tsx
// App 2 知识应用顶部统一导航条（在独立壳 /kb/* 内自动隐身，保留旧 /knowledge/* 路由导航与直达新版入口）
import { Link, useLocation } from 'react-router-dom';
import { useKnowledgeShell } from './KnowledgeShell';

const NAV_ITEMS = [
  { to: '/knowledge/graph', label: '图谱树' },
  { to: '/knowledge/storylines', label: '故事线' },
  { to: '/knowledge/pivot', label: '透视矩阵' },
  { to: '/knowledge/timeline', label: '时间轴' },
  { to: '/knowledge/documents', label: '文档节点' },
  { to: '/knowledge/routes', label: '概念路由' },
  { to: '/knowledge/ingest', label: '入库进度' },
  { to: '/knowledge/runs', label: '运行状况' },
  { to: '/knowledge/research-products', label: '研究产品' },
  { to: '/knowledge/qc', label: '质检卡' },
] as const;

export function KnowledgeNavBar() {
  const { insideShell } = useKnowledgeShell();
  const { pathname } = useLocation();
  if (insideShell) return null;
  return (
    <nav
      aria-label="知识库视图导航"
      style={{
        display: 'flex',
        gap: 6,
        flexWrap: 'wrap',
        alignItems: 'center',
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
              border: active ? '1px solid #c25e3b' : '1px solid transparent',
              background: active ? 'rgba(194, 94, 59, 0.1)' : 'transparent',
              color: active ? '#c25e3b' : '#4b5563',
              fontWeight: active ? 600 : 400,
            }}
          >
            {item.label}
          </Link>
        );
      })}
      <Link
        to="/kb"
        style={{
          marginLeft: 'auto',
          padding: '5px 12px',
          borderRadius: 999,
          fontSize: 12.5,
          textDecoration: 'none',
          background: '#1b242b',
          color: '#fcfbf8',
          fontWeight: 600,
        }}
      >
        ✦ 进入新版知识看板
      </Link>
    </nav>
  );
}
