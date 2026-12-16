// ⌘K 瞬时直达面板 — 搜索全部模块、房间、视图与近期会议

import { useEffect, useMemo, useRef, useState } from 'react';
import './command.css';
import { systemNavItems, mainNavItems } from '../../config/navigation';
import { useNavigate } from 'react-router-dom';
import { meetingAdmin, meetingNav } from '../../apps/meeting/navigation';
import { knowledgeNav, knowledgeAdmin } from '../../apps/knowledge/navigation';
import { ceoPlanningLink, meetingDetailLink } from '../../shared/appLinks';
import { portalCommitments, portalDueThisWeek } from './portalShared';

export interface CommandEntry {
  id: string;
  label: string;
  sub: string;
  group: string;
  path: string;
  keywords?: string;
}

function command(group: string, item: { to: string; label: string }, keywords = ''): CommandEntry {
  return { id: item.to, label: item.label, sub: item.to, group, path: item.to, keywords };
}

const meetingCommands = meetingNav.flatMap(section => section.children
  ? section.children.map(item => {
    const aliases = item.to === portalCommitments() ? '全部承诺 执行账本 履约'
      : item.to === '/meeting/longitudinal' ? '纵向 趋势 漂移' : '';
    return command('会议 · ' + section.label, item, 'meeting ' + aliases);
  })
  : [command('会议', section, 'meeting 会议 纪要')]);

export const portalCommands: CommandEntry[] = [
  ...meetingCommands.filter(item => item.group === '会议'),
  command('会议', { to: '/meeting/new', label: '新建会议纪要' }, 'new upload 新建 上传 录音 转写'),
  ...knowledgeNav.map(item => command('知识库', item, 'kb knowledge')),
  command('会议 · 今天', { to: portalDueThisWeek, label: '本周到期承诺' }, 'meeting 本周到期的承诺 跟进'),
  ...meetingCommands.filter(item => item.group !== '会议'),
  ...meetingAdmin.map(item => command('会议管理', item, 'meeting 管理')),
  ...knowledgeAdmin.map(item => command('知识库管理', item, 'kb knowledge 管理')),

  // CEO 棱镜
  { id: 'ceo-home', label: 'CEO 六棱镜主页', sub: '/ceo/internal/ceo', group: 'CEO 棱镜', path: '/ceo/internal/ceo', keywords: 'ceo prism 棱镜 主页' },
  { id: 'ceo-panorama', label: 'CEO 全景画板 · Panorama', sub: '/ceo/internal/ceo/panorama', group: 'CEO 棱镜', path: '/ceo/internal/ceo/panorama', keywords: 'panorama 全景 熔炉 冰山' },
  { id: 'ceo-compass', label: '方向 · Compass', sub: '/ceo/internal/ceo/compass', group: 'CEO 棱镜', path: '/ceo/internal/ceo/compass', keywords: 'compass 罗盘 方向 战略' },
  { id: 'ceo-boardroom', label: '董事会 · Boardroom', sub: '/ceo/internal/ceo/boardroom', group: 'CEO 棱镜', path: '/ceo/internal/ceo/boardroom', keywords: 'boardroom 董事会 承诺' },
  { id: 'ceo-tower', label: '协调 · Tower', sub: '/ceo/internal/ceo/tower', group: 'CEO 棱镜', path: '/ceo/internal/ceo/tower', keywords: 'tower 塔台 协调' },
  { id: 'ceo-planning', label: 'CEO 规划台', sub: ceoPlanningLink(), group: 'CEO 棱镜', path: ceoPlanningLink(), keywords: 'planning 今日焦点 本周安排 交办 回看 复盘' },
  { id: 'ceo-warroom', label: '团队 · War Room', sub: '/ceo/internal/ceo/war-room', group: 'CEO 棱镜', path: '/ceo/internal/ceo/war-room', keywords: 'warroom 作战室 团队 沙盘' },
  { id: 'ceo-situation', label: '各方 · Situation', sub: '/ceo/internal/ceo/situation', group: 'CEO 棱镜', path: '/ceo/internal/ceo/situation', keywords: 'situation 局势 外部 各方' },
  { id: 'ceo-balcony', label: '个人 · Balcony', sub: '/ceo/internal/ceo/balcony', group: 'CEO 棱镜', path: '/ceo/internal/ceo/balcony', keywords: 'balcony 阳台 复盘 反思' },

  // 内容知识库
  { id: 'cl-overview', label: '内容库 · 产出物总览', sub: '/content-library', group: '内容库与 Wiki', path: '/content-library', keywords: 'content library 内容库 总览' },
  { id: 'cl-wiki', label: 'Wiki 物化空间', sub: '/content-library/wiki', group: '内容库与 Wiki', path: '/content-library/wiki', keywords: 'wiki 知识库 obsidian' },
  { id: 'cl-facts', label: '关键事实浏览', sub: '/content-library/facts', group: '内容库与 Wiki', path: '/content-library/facts', keywords: 'facts 事实 spo' },
  { id: 'cl-entities', label: '实体知识图谱', sub: '/content-library/entities', group: '内容库与 Wiki', path: '/content-library/entities', keywords: 'entities 实体 图谱' },
  { id: 'cl-topics', label: '议题推荐与空白', sub: '/content-library/topics', group: '内容库与 Wiki', path: '/content-library/topics', keywords: 'topics 议题 推荐' },
  { id: 'cl-beliefs', label: '观点演化与争议', sub: '/content-library/beliefs', group: '内容库与 Wiki', path: '/content-library/beliefs', keywords: 'beliefs 观点 演化' },

  // 专家 & 生产流水线
  { id: 'exp-lib', label: '专家库', sub: '/expert-library', group: '专家与流水线', path: '/expert-library', keywords: 'expert 专家 顾问' },
  { id: 'exp-chat', label: '专家对话', sub: '/expert-chat', group: '专家与流水线', path: '/expert-chat', keywords: 'chat 对话 咨询' },
  { id: 'exp-debate', label: '专家辩论', sub: '/expert-debate', group: '专家与流水线', path: '/expert-debate', keywords: 'debate 辩论 蓝军' },
  { id: 'exp-models', label: '心智模型库', sub: '/mental-models', group: '专家与流水线', path: '/mental-models', keywords: 'mental models 心智 模型' },
  { id: 'pipe-tasks', label: '生产任务中心', sub: '/tasks', group: '专家与流水线', path: '/tasks', keywords: 'tasks 任务 流水线' },
  { id: 'pipe-dashboard', label: '流水线仪表盘', sub: '/dashboard', group: '专家与流水线', path: '/dashboard', keywords: 'dashboard 仪表盘 概览' },
  { id: 'pipe-assets', label: '素材库与研报', sub: '/assets', group: '专家与流水线', path: '/assets', keywords: 'assets reports 素材 研报' },
  { id: 'pipe-hot', label: '热点洞察', sub: '/hot-topics', group: '专家与流水线', path: '/hot-topics', keywords: 'hot topics 热点' },

  // 系统
  { id: 'sys-ws', label: '工作区管理', sub: '/settings/workspaces', group: '系统', path: '/settings/workspaces', keywords: 'workspace 工作区 租户 成员' },
  { id: 'sys-home-v2', label: '原首页 · Atelier 门户', sub: '/v2', group: '系统', path: '/v2', keywords: '原首页 旧首页 atelier portal 门户 v2 中枢' },
  { id: 'sys-settings', label: '系统设置', sub: '/settings', group: '系统', path: '/settings', keywords: 'settings 设置 配置' },
];

// Supplement the curated list without duplicating routes or changing the default order.
const knownPaths = new Set(portalCommands.map(item => item.path));
for (const section of [...mainNavItems, ...systemNavItems]) {
  for (const item of [section, ...(section.children ?? [])]) {
    if (knownPaths.has(item.to)) continue;
    portalCommands.push(command(section.label, item));
    knownPaths.add(item.to);
  }
}

interface Props {
  open: boolean;
  onClose: () => void;
  recentMeetings?: Array<{ id: string; title: string; date?: string }>;
}

export function PortalCommandPalette({ open, onClose, recentMeetings = [] }: Props) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const allEntries = useMemo<CommandEntry[]>(() => {
    const dynamic: CommandEntry[] = recentMeetings.slice(0, 5).map((m) => ({
      id: `m-${m.id}`,
      label: m.title || '未命名会议',
      sub: m.date ? `会议 · ${m.date}` : meetingDetailLink(m.id),
      group: '近期会议',
      path: meetingDetailLink(m.id),
      keywords: `meeting 会议 ${m.title}`,
    }));
    return [...dynamic, ...portalCommands];
  }, [recentMeetings]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allEntries.slice(0, 12);
    return allEntries.filter((e) =>
      q.split(/\s+/).every(term => `${e.group} ${e.label} ${e.sub} ${e.keywords ?? ''}`.toLowerCase().includes(term)),
    );
  }, [allEntries, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      const element = dialog.current;
      element?.showModal();
      inputRef.current?.focus();
      return () => element?.close();
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || (e.key !== 'Escape' && inputRef.current && e.target !== inputRef.current)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => Math.min(i + 1, Math.max(0, filtered.length - 1)));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => Math.max(i - 1, 0));
      } else if (e.key === 'Enter' && filtered[activeIndex]) {
        e.preventDefault();
        navigate(filtered[activeIndex].path);
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, filtered, activeIndex, navigate, onClose]);

  useEffect(() => {
    if (open) inputRef.current?.closest('.portal-cmd-dialog')
      ?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  if (!open) return null;

  return (
    <dialog ref={dialog} aria-label="快捷导航" onCancel={onClose}
      className="portal-cmd-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="portal-cmd-dialog">
        <div className="portal-cmd-input-row">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" style={{ color: 'var(--p-ink-3)', flexShrink: 0 }}>
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            className="portal-cmd-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索页面或会议"
            placeholder={recentMeetings.length ? "搜索页面或近期会议" : "搜索页面"}
          />
          <button type="button" aria-label="关闭快捷导航" onClick={onClose}>关闭</button>
        </div>

        <div className="portal-cmd-list">
          {filtered.length === 0 ? (
            <div style={{ padding: '28px 16px', textAlign: 'center', fontSize: 13, color: 'var(--p-ink-3)' }}>
              未找到匹配入口
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                className="portal-cmd-item"
                data-active={idx === activeIndex}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  navigate(item.path);
                  onClose();
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--p-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.label}
                  </div>
                  <div style={{ fontFamily: 'var(--p-mono)', fontSize: 10.5, color: 'var(--p-ink-4)', marginTop: 2 }}>
                    {item.sub}
                  </div>
                </div>
                <span
                  style={{
                    fontFamily: 'var(--p-mono)',
                    fontSize: 10,
                    letterSpacing: '0.08em',
                    padding: '3px 7px',
                    borderRadius: 5,
                    background: 'var(--p-bg)',
                    color: 'var(--p-ink-3)',
                    flexShrink: 0,
                  }}
                >
                  {item.group}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </dialog>
  );
}
