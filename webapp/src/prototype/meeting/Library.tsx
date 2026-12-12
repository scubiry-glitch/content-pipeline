// Library.tsx — 会议纪要库
// 原型来源：/tmp/mn-proto/library.jsx Library / FolderNode / MeetingCard / PreviewPanel
// 三栏：左侧文件夹树 · 中间会议卡片 · 右侧详情预览

import { useState, useMemo, useEffect, useCallback, CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { Chip, Dot, Icon, MonoMeta, SectionLabel } from './_atoms';
import type { IconName } from './_atoms';
import { meetingNotesApi } from '../../api/meetingNotes';
import { useAuth } from '../../contexts/AuthContext';
import { CandidateReview } from './CandidateReview';
import { SuggestionReview } from './SuggestionReview';
import './libraryReview.css';
import { useIsMobile } from '../../shared/useIsMobile';
import { MeetingSearch } from '../../apps/meeting/library/MeetingSearch';

// ── Types ───────────────────────────────────────────────────────────────────

type GroupKey = 'project' | 'client' | 'topic';
type ColorKey = 'accent' | 'teal' | 'amber' | 'ghost';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface TreeNode {
  id: string;
  name: string;
  color?: ColorKey;
  count: number;
  children?: TreeNode[];
}

interface Meeting {
  id: string;
  title: string;
  date: string;
  duration: string;
  attendees: number;
  groups: Record<GroupKey, string>;
  /** 049: 相关方（client）多绑定 — 全部 client scope id；groups.client 仅存第一个作兼容 */
  clientIds?: string[];
  status: string;
  tension: number;
  consensus: number;
  divergence: number;
  groupNames: Record<GroupKey, string>;
  tags: string[];
  archived?: boolean;
}

const runState: Record<string, string> = {
  succeeded: '已解析', queued: '排队中', running: '解析中', failed: '解析失败', cancelled: '已取消',
};

function formatMeetingDate(api: any): string {
  if (api.date_unconfirmed) return '会议日期待确认';
  // 显示优先级：metadata.occurred_at（YYYY-MM-DD 或带时间）> created_at（带时间）
  // 带时间的 ISO 串 → 'YYYY-MM-DD HH:mm'，纯日期串原样显示
  const raw = String(api.occurred_at ?? api.created_at ?? '');
  if (!raw) return '';
  const datePart = raw.slice(0, 10);
  // 检测时间分量：包含 'T' 或 ' ' 后跟数字
  const m = raw.match(/[T\s](\d{2}:\d{2})/);
  return m ? `${datePart} ${m[1]}` : datePart;
}

function adaptApiMeeting(api: any): Meeting {
  const scopes: Array<{ scopeId: string; kind: string; name?: string; slug?: string }> = api.scope_bindings ?? [];
  const clientScopes = scopes.filter((s) => s.kind === 'client');
  const findScope = (kind: string) => scopes.find((s) => s.kind === kind);
  const project = findScope('project');
  const client = findScope('client');
  const topic = findScope('topic');
  const lastRun = api.last_run ?? {};
  const durMin = Number(api.duration_min);
  return {
    id: String(api.id),
    title: String(api.title ?? '未命名会议'),
    date: formatMeetingDate(api),
    duration: Number.isFinite(durMin) && durMin > 0 ? `${durMin} 分钟` : '',
    attendees: Number.isFinite(Number(api.attendee_count)) ? Number(api.attendee_count) : 0,
    groups: {
      project: project?.scopeId ?? '',
      client: client?.scopeId ?? '',
      topic: topic?.scopeId ?? '',
    },
    groupNames: {
      project: project?.name ?? '',
      client: clientScopes.map(s => s.name).filter(Boolean).join(' / '),
      topic: topic?.name ?? '',
    },
    clientIds: clientScopes.map((s) => s.scopeId),
    status: runState[lastRun.state] ?? '未解析',
    tension: Number(api.tension_count ?? 0) || 0,
    consensus: Number(api.consensus_count ?? 0) || 0,
    divergence: Number(api.divergence_count ?? 0) || 0,
    tags: api.meeting_kind ? [String(api.meeting_kind)] : [],
    archived: Boolean(api.archived),
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

async function loadMeetingLibrary(archived: boolean, signal: AbortSignal): Promise<Meeting[]> {
  const status = archived ? 'archived' : 'active';
  const meetings: Meeting[] = [];
  let cursor: string | undefined;
  do {
    const page = await meetingNotesApi.listMeetings({ limit: 100, status, cursor }, signal);
    if (page.meta?.display_state === 'degraded') throw new Error('会议列表暂时无法加载');
    meetings.push(...page.items.map(adaptApiMeeting));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return meetings;
}

function findNode(nodes: TreeNode[], id: string): TreeNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.children) { const r = findNode(n.children, id); if (r) return r; }
  }
  return null;
}

function meetingMeta(m: Meeting) {
  return [m.date, m.duration, m.attendees > 0 && `${m.attendees} 人`].filter(Boolean).join(' · ');
}

const dotColor: Record<ColorKey, string> = {
  accent: 'var(--accent)', teal: 'var(--teal)', amber: 'var(--amber)', ghost: 'var(--ink-4)',
};

function folderRowStyle(active: boolean): CSSProperties {
  return {
    display: 'flex', alignItems: 'center', gap: 8, width: '100%',
    padding: '6px 10px', border: 0, borderRadius: 5, cursor: 'pointer',
    background: active ? 'var(--accent-soft)' : 'transparent',
    color: active ? 'oklch(0.32 0.1 40)' : 'var(--ink-2)',
    fontWeight: active ? 600 : 450, fontSize: 12.5, fontFamily: 'var(--sans)',
    textAlign: 'left', margin: '1px 0',
  };
}

// ── Sub-components ───────────────────────────────────────────────────────────

function FolderNode({
  node, active, onSelect, onRename, renaming, depth = 0, onCommitRename, onDelete,
  onDropMeeting, onAddChild, addingChildId, onCommitAddChild, onCancelAddChild,
}: {
  node: TreeNode;
  active: string | null;
  onSelect: (id: string) => void;
  onRename: (id: string | null) => void;
  renaming: string | null;
  depth?: number;
  /** 双击 → 改名输入；Enter/Blur 时把新值通过这个回调发到上层做 PUT /scopes/:id */
  onCommitRename?: (id: string, newName: string) => void;
  /** 悬停时显示的删除按钮回调 */
  onDelete?: (node: TreeNode) => void;
  /** 拖拽落点：把 meetingId 绑到 node.id 这个 scope 上 */
  onDropMeeting?: (meetingId: string, scopeId: string) => void;
  /** 在该 node 下新建子分组（hover 时显示「+ 子」按钮触发） */
  onAddChild?: (parentId: string) => void;
  /** 当前正在该 node 下显示创建子分组 inline 表单的 id */
  addingChildId?: string | null;
  /** 提交内联创建子分组（提供 newName） */
  onCommitAddChild?: (parentId: string, newName: string) => void;
  /** 取消内联创建 */
  onCancelAddChild?: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [hover, setHover] = useState(false);
  const [dragHover, setDragHover] = useState(false);
  const isActive = active === node.id;
  const isAddingHere = addingChildId === node.id;
  const dropEnabled = !!onDropMeeting;
  return (
    <div onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect(node.id)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(node.id); } }}
        onDragOver={dropEnabled ? (e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'link';
          setDragHover(true);
        } : undefined}
        onDragLeave={dropEnabled ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragHover(false); } : undefined}
        onDrop={dropEnabled ? (e) => {
          e.preventDefault();
          setDragHover(false);
          const mid = e.dataTransfer.getData('application/x-meeting-id') || e.dataTransfer.getData('text/plain');
          if (mid) onDropMeeting(mid, node.id);
        } : undefined}
        style={{
          ...folderRowStyle(isActive), paddingLeft: 8 + depth * 14,
          ...(dragHover ? {
            outline: '2px solid var(--accent)', outlineOffset: -2,
            background: 'var(--accent-soft)',
          } : {}),
        }}>
        {node.children ? (
          <span onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
            style={{ display: 'flex', cursor: 'pointer', color: 'var(--ink-3)' }}>
            <Icon name="chevronDown" size={12} style={{ transform: open ? 'none' : 'rotate(-90deg)', transition: 'transform 0.15s' }} />
          </span>
        ) : (
          <span style={{ width: 12, display: 'inline-block' }} />
        )}
        <Dot color={dotColor[node.color ?? 'ghost']} size={7} />
        {renaming === node.id ? (
          <input autoFocus defaultValue={node.name}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              const v = e.currentTarget.value.trim();
              if (v && v !== node.name) onCommitRename?.(node.id, v);
              onRename(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const v = (e.currentTarget as HTMLInputElement).value.trim();
                if (v && v !== node.name) onCommitRename?.(node.id, v);
                onRename(null);
              } else if (e.key === 'Escape') {
                onRename(null);
              }
            }}
            style={{
              flex: 1, border: '1px solid var(--accent)', borderRadius: 3, padding: '1px 5px',
              fontSize: 12.5, fontFamily: 'var(--sans)', outline: 'none', background: 'var(--paper)',
            }}
          />
        ) : (
          <span
            onDoubleClick={e => { e.stopPropagation(); onRename(node.id); }}
            style={{ flex: 1, textAlign: 'left', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
            title="双击改名"
          >{node.name}</span>
        )}
        {hover && (onCommitRename || onDelete || onAddChild) && renaming !== node.id ? (
          <span style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            {onAddChild && (
              <button
                type="button"
                title={`在「${node.name}」下新建子分组`}
                onClick={(e) => { e.stopPropagation(); setOpen(true); onAddChild(node.id); }}
                style={{
                  cursor: 'pointer',
                  color: 'var(--ink-3)',
                  border: '1px solid var(--line-2)',
                  background: 'var(--paper)',
                  borderRadius: 4,
                  padding: '1px 5px',
                  fontSize: 10,
                  lineHeight: 1.2,
                  fontFamily: 'var(--sans)',
                }}
              >
                +子
              </button>
            )}
            {onCommitRename && (
              <span
                role="button"
                title="改名（也可双击节点名）"
                onClick={(e) => { e.stopPropagation(); onRename(node.id); }}
                style={{
                  cursor: 'pointer', color: 'var(--ink-4)',
                  padding: '0 4px', fontSize: 11, lineHeight: 1, fontFamily: 'var(--sans)',
                }}
              >
                改名
              </span>
            )}
            {onDelete && (
              <span
                role="button"
                title="删除分组"
                onClick={(e) => { e.stopPropagation(); onDelete(node); }}
                style={{ display: 'flex', cursor: 'pointer', color: 'var(--ink-4)', padding: 2 }}
              >
                <Icon name="x" size={12} />
              </span>
            )}
          </span>
        ) : (
          <MonoMeta style={{ fontSize: 10 }}>{node.count}</MonoMeta>
        )}
      </div>
      {/* 子分组创建内联表单（替代 window.prompt） */}
      {isAddingHere && onCommitAddChild && (
        <InlineCreateScope
          parentName={node.name}
          paddingLeft={28 + depth * 14}
          onSubmit={(name) => onCommitAddChild(node.id, name)}
          onCancel={() => onCancelAddChild?.()}
        />
      )}
      {node.children && open && (
        <div>
          {node.children.map(c => (
            <FolderNode key={c.id} node={c} active={active} onSelect={onSelect}
              onRename={onRename} renaming={renaming} depth={depth + 1}
              onCommitRename={onCommitRename} onDelete={onDelete}
              onDropMeeting={onDropMeeting}
              onAddChild={onAddChild}
              addingChildId={addingChildId}
              onCommitAddChild={onCommitAddChild}
              onCancelAddChild={onCancelAddChild}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// 内联创建分组（替代 window.prompt UX）— 顶层 / 子层共用
function InlineCreateScope({
  parentName, paddingLeft, onSubmit, onCancel,
}: {
  parentName?: string;
  paddingLeft: number;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [val, setVal] = useState('');
  return (
    <div style={{
      paddingLeft, paddingRight: 6, paddingTop: 4, paddingBottom: 4,
    }}>
      {parentName && (
        <div style={{ fontSize: 10, color: 'var(--ink-4)', marginBottom: 3 }}>
          在 <span style={{ color: 'var(--ink-3)' }}>{parentName}</span> 下
        </div>
      )}
      <div style={{ display: 'flex', gap: 4 }}>
        <input
          autoFocus
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { const v = val.trim(); if (v) onSubmit(v); }
            if (e.key === 'Escape') onCancel();
          }}
          placeholder="子分组名称"
          style={{
            flex: 1, padding: '3px 6px', border: '1px solid var(--accent)', borderRadius: 3,
            fontSize: 12, fontFamily: 'var(--sans)', outline: 'none', background: 'var(--paper)',
          }}
        />
        <button
          onClick={() => { const v = val.trim(); if (v) onSubmit(v); }}
          disabled={!val.trim()}
          style={{
            padding: '3px 8px', fontSize: 11, border: '1px solid var(--ink)',
            background: val.trim() ? 'var(--ink)' : 'var(--paper)',
            color: val.trim() ? 'var(--paper)' : 'var(--ink-4)',
            borderRadius: 3, cursor: val.trim() ? 'pointer' : 'not-allowed',
          }}
        >建</button>
        <button
          onClick={onCancel}
          style={{ padding: '3px 4px', border: 0, background: 'transparent', cursor: 'pointer', color: 'var(--ink-4)', fontSize: 11 }}
          title="取消"
        >×</button>
      </div>
    </div>
  );
}

// 分页器 · 上 / 下一页 + 页码跳转
function Pager({ page, totalPages, total, pageSize, onChange }: {
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  onChange: (p: number) => void;
}) {
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  // 紧凑页码：始终显示首/末，当前 ±1，省略号填充
  const pages: Array<number | 'ellipsis'> = [];
  const push = (v: number | 'ellipsis') => {
    if (v === 'ellipsis') {
      if (pages[pages.length - 1] !== 'ellipsis') pages.push(v);
    } else {
      if (!pages.includes(v)) pages.push(v);
    }
  };
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || (i >= page - 1 && i <= page + 1)) {
      push(i);
    } else if (i < page - 1 || i > page + 1) {
      push('ellipsis');
    }
  }

  const btn = (disabled: boolean, active = false): CSSProperties => ({
    padding: '4px 10px', minWidth: 28, height: 28,
    border: active ? '1px solid var(--ink)' : '1px solid var(--line-2)',
    background: active ? 'var(--ink)' : 'var(--paper)',
    color: active ? 'var(--paper)' : disabled ? 'var(--ink-4)' : 'var(--ink-2)',
    borderRadius: 5, fontSize: 12, cursor: disabled ? 'not-allowed' : 'pointer',
    fontFamily: 'var(--sans)', fontWeight: active ? 600 : 450,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  });

  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      gap: 12, marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--line-2)',
      flexWrap: 'wrap',
    }}>
      <MonoMeta>{from}–{to} / {total}</MonoMeta>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <button disabled={page <= 1} onClick={() => onChange(page - 1)} style={btn(page <= 1)}>‹</button>
        {pages.map((p, i) =>
          p === 'ellipsis' ? (
            <span key={`e${i}`} style={{ padding: '0 4px', color: 'var(--ink-4)', fontSize: 12 }}>…</span>
          ) : (
            <button key={p} onClick={() => onChange(p)} style={btn(false, p === page)}>{p}</button>
          ),
        )}
        <button disabled={page >= totalPages} onClick={() => onChange(page + 1)} style={btn(page >= totalPages)}>›</button>
      </div>
    </div>
  );
}

function MiniStat({ icon, color, v, label }: { icon: IconName; color: string; v: number; label: string }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 4,
      padding: '2px 8px', background: 'var(--paper-2)', border: '1px solid var(--line-2)',
      borderRadius: 99, fontSize: 10.5, color: 'var(--ink-2)',
    }}>
      <Icon name={icon} size={10} style={{ color }} />
      <span style={{ fontWeight: 600, color: 'var(--ink)' }}>{v}</span>
      <span style={{ color: 'var(--ink-3)' }}>{label}</span>
    </div>
  );
}

function MeetingCard({ m, active, onClick, onOpen, groupName, draggable }: {
  m: Meeting; active: boolean; onClick: () => void; onOpen: () => void; groupName: string;
  /** 是否允许拖拽到左侧分组节点（API 模式 + UUID id 才开启） */
  draggable?: boolean;
}) {
  const [isDragging, setIsDragging] = useState(false);
  // 改用 div + role=button 包裹: 部分浏览器（含 Safari/某些 Chrome 配置）对
  // <button draggable> 的 dragstart 事件触发不可靠, 用 div 最稳。
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onDoubleClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onClick();
        else if (e.key === ' ') { e.preventDefault(); onClick(); }
      }}
      draggable={draggable}
      onDragStart={draggable ? (e) => {
        e.dataTransfer.effectAllowed = 'linkMove';
        e.dataTransfer.setData('application/x-meeting-id', m.id);
        e.dataTransfer.setData('text/plain', m.id);
        setIsDragging(true);
      } : undefined}
      onDragEnd={draggable ? () => setIsDragging(false) : undefined}
      className="ml-card"
      title={draggable ? '⋮⋮ 拖到左侧分组节点绑定 · 单击预览 · 双击打开' : '点击查看会议预览'}
      style={{
        position: 'relative',
        textAlign: 'left', background: 'var(--paper)',
        border: active ? '1px solid var(--accent)' : '1px solid var(--line-2)',
        borderRadius: 8, padding: '14px 16px', cursor: draggable ? 'grab' : 'pointer',
        display: 'flex', flexDirection: 'column', gap: 10,
        boxShadow: active ? '0 0 0 3px var(--accent-soft)' : 'none',
        fontFamily: 'var(--sans)', color: 'var(--ink)',
        opacity: isDragging ? 0.4 : 1,
        userSelect: draggable ? 'none' : 'auto',  // 拖拽时不闪烁选区
      }}
    >
      {/* 显式拖拽手柄 — 让用户知道这张卡可以拖 */}
      {draggable && (
        <div
          aria-hidden
          style={{
            position: 'absolute', top: 6, right: 6,
            fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--ink-4)',
            letterSpacing: -1, lineHeight: 1, userSelect: 'none', pointerEvents: 'none',
          }}
        >⋮⋮</div>
      )}
      <div className="ml-meta">{[meetingMeta(m), groupName].filter(Boolean).join(' · ')}</div>
      <div className="ml-name">{m.title}</div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {m.tension > 0 && <MiniStat icon="bolt" color="var(--accent)" v={m.tension} label="张力" />}
        {m.consensus > 0 && <MiniStat icon="check" color="var(--teal)" v={m.consensus} label="共识" />}
        {m.divergence > 0 && <MiniStat icon="git" color="var(--teal)" v={m.divergence} label="分歧" />}
        <span className="ml-meta" style={{ marginLeft: 'auto' }}>{m.status}</span>
      </div>
    </div>
  );
}

function GroupRow({ label, v }: { label: string; v: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
      <MonoMeta style={{ width: 36 }}>{label}</MonoMeta>
      <span style={{ color: 'var(--ink)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v}</span>
    </div>
  );
}

function StatBox({ label, v, tone }: { label: string; v: number; tone: 'accent' | 'teal' | 'amber' }) {
  const colors = {
    accent: { bg: 'var(--accent-soft)', fg: 'oklch(0.32 0.1 40)',   bd: 'oklch(0.85 0.07 40)' },
    teal:   { bg: 'var(--teal-soft)',   fg: 'oklch(0.3 0.08 200)',  bd: 'oklch(0.85 0.05 200)' },
    amber:  { bg: 'var(--amber-soft)',  fg: 'oklch(0.38 0.09 75)',  bd: 'oklch(0.85 0.07 75)' },
  }[tone];
  return (
    <div style={{ background: colors.bg, border: `1px solid ${colors.bd}`, borderRadius: 6, padding: '10px 12px' }}>
      <div style={{ fontFamily: 'var(--mono)', fontSize: 10, color: colors.fg, letterSpacing: 0.3, textTransform: 'uppercase' }}>{label}</div>
      <div style={{ fontFamily: 'var(--serif)', fontSize: 22, fontWeight: 600, color: colors.fg, marginTop: 2, letterSpacing: '-0.01em' }}>{v}</div>
    </div>
  );
}

type PreviewAction = 'view-a' | 'view-b' | 'view-c' | 'move' | 'archive' | 'unarchive' | 'delete';

// ── MoveToScopeModal ────────────────────────────────────────────────────────
// 替代 window.prompt 的「移动到其他分组」UI
function MoveToScopeModal({
  meeting, tree, currentScopeId, currentScopeIds, multi, groupKindLabel, busy,
  onBind, onUnbind, onClose,
}: {
  meeting: Meeting;
  tree: TreeNode[];
  currentScopeId: string | null;
  /** 049: 相关方多绑定 — 已绑的全部 scope id；multi=true 时生效 */
  currentScopeIds?: string[];
  /** 049: 相关方模式 — 弹窗从「移动到」变为「添加/移除」 */
  multi?: boolean;
  groupKindLabel: string;
  busy: boolean;
  onBind: (scopeId: string) => void;
  onUnbind: (scopeId?: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');

  // 把 tree 拍平成 [{node, depth}] 便于过滤显示
  type FlatRow = { node: TreeNode; depth: number };
  const flat = useMemo(() => {
    const out: FlatRow[] = [];
    const walk = (nodes: TreeNode[], depth: number) => {
      for (const n of nodes) {
        out.push({ node: n, depth });
        if (n.children) walk(n.children, depth + 1);
      }
    };
    walk(tree, 0);
    return out;
  }, [tree]);

  const q = query.trim().toLowerCase();
  const filtered = q.length === 0 ? flat : flat.filter((r) => r.node.name.toLowerCase().includes(q));

  // ESC 关闭
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 80,
        background: 'rgba(0,0,0,0.32)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 24, fontFamily: 'var(--sans)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 460, maxWidth: '100%', maxHeight: '80dvh', display: 'flex', flexDirection: 'column',
          background: 'var(--paper)', border: '1px solid var(--line)',
          borderRadius: 10, boxShadow: '0 16px 48px -12px rgba(0,0,0,0.32)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div style={{ padding: '14px 18px 10px', borderBottom: '1px solid var(--line-2)' }}>
          <SectionLabel>{multi ? '添加 / 移除相关方' : `移动到 ${groupKindLabel}`}</SectionLabel>
          <div style={{
            fontFamily: 'var(--serif)', fontSize: 14, fontWeight: 600,
            color: 'var(--ink)', marginTop: 6, lineHeight: 1.35,
            overflow: 'hidden', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2,
          }}>
            {meeting.title}
          </div>
          {(multi ? (currentScopeIds?.length ?? 0) > 0 : !!currentScopeId) && (
            <div style={{
              marginTop: 8, padding: '6px 10px',
              background: 'var(--accent-soft)', border: '1px solid oklch(0.85 0.07 40)',
              borderRadius: 5, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
              fontSize: 12, color: 'oklch(0.32 0.1 40)',
            }}>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 9, letterSpacing: 0.3 }}>当前</span>
              {multi ? (
                <span style={{ display: 'flex', flexWrap: 'wrap', gap: 4, flex: 1 }}>
                  {(currentScopeIds ?? []).map((id) => (
                    <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', border: '1px solid oklch(0.85 0.07 40)', borderRadius: 99, background: 'var(--paper)' }}>
                      <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {findNode(tree, id)?.name ?? id}
                      </span>
                      <button
                        onClick={() => onUnbind(id)}
                        disabled={busy}
                        style={{ border: 0, background: 'transparent', cursor: busy ? 'not-allowed' : 'pointer', color: 'oklch(0.4 0.12 40)', fontSize: 11, padding: 0, lineHeight: 1 }}
                        title="移除该相关方（不删除会议）"
                      >✕</button>
                    </span>
                  ))}
                </span>
              ) : (
                <>
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {findNode(tree, currentScopeId ?? '')?.name ?? currentScopeId}
                  </span>
                  <button
                    onClick={() => onUnbind()}
                    disabled={busy}
                    style={{
                      border: '1px solid oklch(0.85 0.07 40)', background: 'var(--paper)',
                      color: 'oklch(0.4 0.12 40)', padding: '2px 8px', borderRadius: 99,
                      fontSize: 11, cursor: busy ? 'not-allowed' : 'pointer',
                      opacity: busy ? 0.5 : 1, fontFamily: 'var(--sans)',
                    }}
                    title="移出当前分组（不删除会议）"
                  >× 解除绑定</button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Search */}
        <div style={{ padding: '10px 18px', borderBottom: '1px solid var(--line-2)' }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 8,
            background: 'var(--paper-2)', border: '1px solid var(--line-2)',
            borderRadius: 6, padding: '6px 10px',
          }}>
            <Icon name="search" size={12} style={{ color: 'var(--ink-3)' }} />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`搜索${groupKindLabel}…`}
              style={{
                flex: 1, border: 0, background: 'transparent',
                fontSize: 13, color: 'var(--ink)', fontFamily: 'var(--sans)', outline: 'none',
              }}
            />
          </div>
        </div>

        {/* Scope list */}
        <div style={{ overflowY: 'auto', padding: '8px 12px', flex: 1 }}>
          {filtered.length === 0 && (
            <div style={{ padding: '16px 8px', textAlign: 'center', fontSize: 12, color: 'var(--ink-4)' }}>
              {flat.length === 0 ? '暂无可用分组' : '无匹配项'}
            </div>
          )}
          {filtered.map(({ node, depth }) => {
            const isBound = multi ? (currentScopeIds ?? []).includes(node.id) : node.id === currentScopeId;
            const disabled = busy || (!multi && isBound);
            return (
              <button
                key={node.id}
                onClick={() => { if (busy) return; if (multi && isBound) onUnbind(node.id); else if (!isBound) onBind(node.id); }}
                disabled={disabled}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                  padding: '7px 10px', paddingLeft: 10 + depth * 14,
                  border: 0, borderRadius: 5,
                  background: isBound ? 'var(--accent-soft)' : 'transparent',
                  color: isBound ? 'oklch(0.4 0.1 40)' : 'var(--ink-2)',
                  cursor: disabled && !(multi && isBound) ? 'default' : 'pointer',
                  fontSize: 12.5, fontFamily: 'var(--sans)', textAlign: 'left',
                  margin: '1px 0',
                }}
                onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.background = 'var(--paper-2)'; }}
                onMouseLeave={(e) => { if (!isBound) e.currentTarget.style.background = 'transparent'; }}
              >
                <Dot color={dotColor[node.color ?? 'ghost']} size={6} />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {node.name}
                </span>
                {isBound && (
                  <MonoMeta style={{ fontSize: 9.5, color: 'oklch(0.4 0.1 40)' }}>{multi ? '点击移除' : '当前'}</MonoMeta>
                )}
                {!isBound && (
                  <MonoMeta style={{ fontSize: 10 }}>{node.count}</MonoMeta>
                )}
              </button>
            );
          })}
        </div>

        {/* Footer */}
        <div style={{
          padding: '10px 18px', borderTop: '1px solid var(--line-2)',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          background: 'var(--paper-2)',
        }}>
          <div className="ml-drag-hint" style={{ fontSize: 12, color: 'var(--ink-3)' }}>
            也可以将会议卡片拖到左侧分组。
          </div>
          <button
            onClick={onClose}
            style={{
              border: '1px solid var(--line)', background: 'var(--paper)',
              padding: '5px 12px', borderRadius: 5, cursor: 'pointer',
              fontSize: 12, color: 'var(--ink-2)', fontFamily: 'var(--sans)',
            }}
          >取消</button>
        </div>
      </div>
    </div>
  );
}

function PreviewPanel({ m, onAction, onClose, busy }: {
  m: Meeting;
  onAction: (action: PreviewAction, m: Meeting) => void;
  onClose: () => void;
  busy?: PreviewAction | null;
}) {
  const quickActions: Array<{ icon: IconName; label: string; action: PreviewAction }> = [
    { icon: 'book',    label: '读 · 议题与纪要',          action: 'view-a' },
    { icon: 'layers',  label: '析 · 分歧与人物',          action: 'view-b' },
    { icon: 'network', label: '核 · 复核与原文',          action: 'view-c' },
    { icon: 'folder',  label: '移动到其他分组…',         action: 'move'   },
  ];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <SectionLabel>预览</SectionLabel>
          <button
            onClick={onClose}
            title="关闭预览"
            style={{
              border: 0, background: 'transparent', cursor: 'pointer',
              color: 'var(--ink-4)', padding: '2px 4px', display: 'flex',
            }}
          >
            <Icon name="x" size={15} />
          </button>
        </div>
        <h3 style={{ fontFamily: 'var(--serif)', fontSize: 20, fontWeight: 600, margin: '6px 0 10px', letterSpacing: '-0.005em', lineHeight: 1.25 }}>
          {m.title}
        </h3>
        <div style={{ fontSize: 12, color: 'var(--ink-3)', lineHeight: 1.7 }}>
          {[meetingMeta(m), m.status].filter(Boolean).join(' · ')}
        </div>
      </div>

      <div style={{ height: 1, background: 'var(--line-2)' }} />

      <div>
        <SectionLabel>归属分组</SectionLabel>
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <GroupRow label="项目" v={m.groupNames.project || '未分组'} />
          <GroupRow label="相关方" v={m.groupNames.client || '未分组'} />
          <GroupRow label="主题" v={m.groupNames.topic || '未分组'} />
        </div>
        <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {m.tags.map((t, i) => <Chip key={i} tone="ghost">{t}</Chip>)}
        </div>
      </div>

      <div style={{ height: 1, background: 'var(--line-2)' }} />

      {(m.tension + m.consensus + m.divergence) > 0 && <div>
        <SectionLabel>解析摘要</SectionLabel>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginTop: 10 }}>
          {m.tension > 0 && <StatBox label="张力" v={m.tension} tone="accent" />}
          {m.consensus > 0 && <StatBox label="共识" v={m.consensus} tone="amber" />}
          {m.divergence > 0 && <StatBox label="分歧" v={m.divergence} tone="teal" />}
        </div>
      </div>}

      <div style={{ padding: '12px 14px', background: 'var(--paper-2)', border: '1px solid var(--line-2)', borderRadius: 6 }}>
        <SectionLabel>快速动作</SectionLabel>
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {quickActions.map((x, i) => (
            <button key={i} onClick={() => onAction(x.action, m)} style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px',
              border: '1px solid var(--line-2)', background: 'var(--paper)', borderRadius: 5,
              cursor: 'pointer', fontSize: 12.5, fontFamily: 'var(--sans)', color: 'var(--ink-2)',
            }}>
              <Icon name={x.icon} size={13} />
              {x.label}
              <Icon name="chevron" size={11} style={{ marginLeft: 'auto', color: 'var(--ink-4)' }} />
            </button>
          ))}
        </div>
      </div>

      {/* 归档 / 删除 · 不可逆操作单独分组，提示明显 */}
      <div style={{ padding: '12px 14px', background: 'var(--paper-2)', border: '1px solid var(--line-2)', borderRadius: 6 }}>
        <SectionLabel>归档和删除</SectionLabel>
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {m.archived ? (
            <button
              onClick={() => onAction('unarchive', m)}
              disabled={busy === 'unarchive'}
              style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px',
                border: '1px solid var(--line-2)', background: 'var(--paper)', borderRadius: 5,
                cursor: busy === 'unarchive' ? 'not-allowed' : 'pointer', fontSize: 12.5, fontFamily: 'var(--sans)', color: 'var(--ink-2)',
                opacity: busy === 'unarchive' ? 0.6 : 1,
              }}
            >
              <Icon name="folder" size={13} />
              {busy === 'unarchive' ? '处理中…' : '取消归档 · 恢复到列表'}
            </button>
          ) : (
            <button
              onClick={() => onAction('archive', m)}
              disabled={busy === 'archive'}
              title="归档后从默认列表移除，可在「查看归档」下找回"
              style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px',
                border: '1px solid var(--line-2)', background: 'var(--paper)', borderRadius: 5,
                cursor: busy === 'archive' ? 'not-allowed' : 'pointer', fontSize: 12.5, fontFamily: 'var(--sans)', color: 'var(--ink-2)',
                opacity: busy === 'archive' ? 0.6 : 1,
              }}
            >
              <Icon name="folder" size={13} />
              {busy === 'archive' ? '处理中…' : '归档会议'}
            </button>
          )}
          <button
            onClick={() => onAction('delete', m)}
            disabled={busy === 'delete'}
            title="物理删除会议及其全部解析记录，不可恢复"
            style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px',
              border: '1px solid oklch(0.85 0.1 25)', background: 'oklch(0.98 0.02 25)',
              borderRadius: 5, color: 'oklch(0.45 0.18 25)', fontSize: 12.5, fontFamily: 'var(--sans)',
              cursor: busy === 'delete' ? 'not-allowed' : 'pointer',
              opacity: busy === 'delete' ? 0.6 : 1,
            }}
          >
            <Icon name="x" size={13} />
            {busy === 'delete' ? '删除中…' : '永久删除 · 不可恢复'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main export ─────────────────────────────────────────────────────────────

export function Library() {
  const { currentWorkspace } = useAuth();
  if (!currentWorkspace) return <p role="status">请先选择工作区。</p>;
  return <LibraryContent key={currentWorkspace.id} />;
}

function LibraryContent() {
  const navigate = useNavigate();
  const [groupBy, setGroupBy] = useState<GroupKey>('project');
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const isMobile = useIsMobile(767);
  const usePreviewSheet = useIsMobile(1180);
  const [apiMeetings, setApiMeetings] = useState<Meeting[] | null>(null);
  const [apiState, setApiState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [scopeFailures, setScopeFailures] = useState<GroupKey[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  // parentScopeId / parent_scope_id 兼容后端 camelCase + snake_case
  type ApiScope = {
    id: string; kind: 'project' | 'client' | 'topic'; slug: string; name: string;
    status?: string;
    parentScopeId?: string | null;
    parent_scope_id?: string | null;
  };
  const [apiScopes, setApiScopes] = useState<Record<GroupKey, ApiScope[]> | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const reloadLibrary = () => setReloadTick((t) => t + 1);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setApiState('loading');
    setScopeFailures([]);
    loadMeetingLibrary(showArchived, controller.signal)
      .then((meetings) => {
        if (cancelled) return;
        setApiMeetings(meetings);
        setApiState('ok');
      })
      .catch(() => {
        if (cancelled) return;
        setApiState('error');
      });
    Promise.allSettled([
      meetingNotesApi.listScopes({ kind: 'project' }),
      meetingNotesApi.listScopes({ kind: 'client' }),
      meetingNotesApi.listScopes({ kind: 'topic' }),
    ]).then((results) => {
      if (cancelled) return;
      const next: Record<GroupKey, ApiScope[]> = { project: [], client: [], topic: [] };
      const kinds: GroupKey[] = ['project', 'client', 'topic'];
      const failed: GroupKey[] = [];
      results.forEach((r, i) => {
        if (r.status === 'fulfilled' && Array.isArray(r.value?.items)) {
          next[kinds[i]] = (r.value.items as ApiScope[]).filter((x) => x?.id);
        } else failed.push(kinds[i]);
      });
      setScopeFailures(failed);
      setApiScopes(next);
    });
    return () => { cancelled = true; controller.abort(); };
  }, [showArchived, reloadTick]);
  const meetingsDisplay = apiState === 'ok' ? (apiMeetings ?? []) : [];
  const isLoading = apiState === 'loading';
  const isApiError = apiState === 'error';

  const tree: TreeNode[] = useMemo(() => {
    if (apiScopes && apiScopes[groupBy]?.length) {
      const counts = new Map<string, number>();
      for (const m of (apiMeetings ?? [])) {
        // 049: 相关方多绑定 — 一场会议给多个 client 节点各计一次
        const gids = groupBy === 'client'
          ? (m.clientIds ?? (m.groups.client ? [m.groups.client] : []))
          : [m.groups[groupBy]];
        for (const gid of gids) {
          if (gid) counts.set(gid, (counts.get(gid) ?? 0) + 1);
        }
      }
      const colorPool: ColorKey[] = ['accent', 'teal', 'amber', 'ghost'];
      // Pass 1: 建 id → 节点 map（带空 children）
      const idMap = new Map<string, TreeNode & { _parent: string | null }>();
      apiScopes[groupBy].forEach((s, i) => {
        idMap.set(s.id, {
          id: s.id,
          name: s.name,
          color: colorPool[i % colorPool.length],
          count: counts.get(s.id) ?? counts.get(s.slug) ?? 0,
          children: [],
          _parent: s.parentScopeId ?? s.parent_scope_id ?? null,
        });
      });
      // Pass 2: 把每个非根节点挂到父节点 children
      const roots: TreeNode[] = [];
      idMap.forEach((node) => {
        const parentId = node._parent;
        if (parentId && idMap.has(parentId)) {
          idMap.get(parentId)!.children!.push(node);
        } else {
          roots.push(node);
        }
      });
      // Pass 3: 节点按 name 中文排序；空 children 数组转 undefined（FolderNode 据此决定显示 caret）
      const sortDeep = (nodes: TreeNode[]) => {
        nodes.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
        nodes.forEach((n) => {
          if (n.children && n.children.length === 0) (n as any).children = undefined;
          else if (n.children) sortDeep(n.children);
        });
      };
      sortDeep(roots);
      return roots;
    }
    return [];
  }, [apiScopes, groupBy, apiMeetings]);

  const groupOptions = useMemo(() => {
    function flatten(nodes: TreeNode[], prefix = ''): Array<{ id: string; label: string }> {
      return nodes.flatMap(n => [{ id: n.id, label: prefix + n.name }, ...flatten(n.children ?? [], prefix + n.name + ' / ')]);
    }
    return flatten(tree);
  }, [tree]);

  const matchGroup = (m: Meeting, gid: string | null): boolean => {
    if (!gid) return true;
    // 049: 相关方多绑定 — 会议挂在任一命中的 client 节点（含父级后代）下都显示
    const mids = groupBy === 'client'
      ? (m.clientIds ?? (m.groups.client ? [m.groups.client] : []))
      : [m.groups[groupBy]];
    if (mids.includes(gid)) return true;
    // 递归：选中父级时, 后代节点（任意深度）下绑定的会议也要显示
    const node = findNode(tree, gid);
    if (!node?.children) return false;
    const collectDescendants = (n: TreeNode): string[] =>
      (n.children ?? []).flatMap((c) => [c.id, ...collectDescendants(c)]);
    const descendants = collectDescendants(node);
    return mids.some((mid) => descendants.includes(mid));
  };

  const [searchQuery, setSearchQuery] = useState('');
  const normalizedQ = searchQuery.trim().toLowerCase();
  const grouped = meetingsDisplay.filter(m => matchGroup(m, activeGroup));
  const visible = !normalizedQ ? grouped : grouped.filter(m =>
    [m.title, ...m.tags, ...Object.values(m.groupNames)].join(' ').toLowerCase().includes(normalizedQ));
  const selected = selectedId ? (meetingsDisplay.find(m => m.id === selectedId) ?? null) : null;
  const closePreview = useCallback(() => setSelectedId(null), []);

  // 分页：客户端切片 visible · 过滤变化时回到第 1 页
  const PAGE_SIZE = 20;
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
    setSelectedId(null);
  }, [activeGroup, groupBy, searchQuery, showArchived]);
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedVisible = visible.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const [busyAction, setBusyAction] = useState<PreviewAction | null>(null);
  // 移动到分组的 modal: 非 null 时显示
  const [moveModalMeeting, setMoveModalMeeting] = useState<Meeting | null>(null);

  // ── Scope CRUD ────────────────────────────────────────────────────────────
  const slugify = (s: string): string => {
    // 中文 → 拼音是个大坑；这里用 base36 timestamp 作为后缀以保证 UNIQUE(kind,slug)
    const ascii = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const tail = Date.now().toString(36).slice(-5);
    return ascii ? `${ascii}-${tail}` : `s-${tail}`;
  };
  // 顶层创建：内联表单 toggle（不再用 window.prompt）
  const [addingRoot, setAddingRoot] = useState(false);
  // 子层创建：当前正在某 scope 下显示创建表单的 scope.id
  const [addingChildId, setAddingChildId] = useState<string | null>(null);
  const handleAddScope = async (name: string, parentScopeId: string | null = null) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      await meetingNotesApi.createScope({
        kind: groupBy,
        slug: slugify(trimmed),
        name: trimmed,
        parentScopeId,
      });
      setAddingRoot(false);
      setAddingChildId(null);
      reloadLibrary();
    } catch (e: any) { alert(`创建失败：${e?.message ?? e}`); }
  };
  // 拖拽落到 scope 上 → bind meeting；已绑定时静默跳过；非 UUID 给明确提示
  const handleDropMeeting = async (meetingId: string, scopeId: string) => {
    if (!UUID_RE.test(scopeId) || !UUID_RE.test(meetingId)) {
      alert('无法识别会议或分组，请刷新后再试。');
      return;
    }
    const meet = (apiMeetings ?? []).find((x) => x.id === meetingId);
    const alreadyBound = meet && (groupBy === 'client'
      ? (meet.clientIds ?? []).includes(scopeId)
      : meet.groups[groupBy] === scopeId);
    if (alreadyBound) {
      // 已绑定: 视觉上无操作即可
      return;
    }
    try {
      // 049: 相关方拖拽 = 添加（后端对 client 不再替换旧绑定）；项目/主题仍替换
      await meetingNotesApi.bindMeeting(scopeId, meetingId, groupBy === 'client' ? '由 library 拖拽添加相关方' : '由 library 拖拽');
      reloadLibrary();
    } catch (e: any) {
      alert(`绑定失败：${e?.message ?? e}`);
    }
  };
  const handleRenameScope = async (id: string, newName: string) => {
    const name = newName.trim();
    if (!name) return;
    if (!UUID_RE.test(id)) { alert('找不到该分组，请刷新后再试。'); return; }
    try {
      await meetingNotesApi.updateScope(id, { name });
      reloadLibrary();
    } catch (e: any) { alert(`改名失败：${e?.message ?? e}`); }
  };
  const handleDeleteScope = async (node: TreeNode) => {
    if (!UUID_RE.test(node.id)) { alert('找不到该分组，请刷新后再试。'); return; }
    const confirmed = window.confirm(
      `删除分组「${node.name}」？\n\n该分组下的会议绑定会被解除，但会议本身不会被删除。`,
    );
    if (!confirmed) return;
    try {
      await meetingNotesApi.deleteScope(node.id);
      if (activeGroup === node.id) setActiveGroup(null);
      reloadLibrary();
    } catch (e: any) { alert(`删除失败：${e?.message ?? e}`); }
  };

  const handlePreviewAction = async (action: PreviewAction, m: Meeting) => {
    if (action === 'view-a') return navigate(`/meeting/${m.id}/a`);
    if (action === 'view-b') return navigate(`/meeting/${m.id}/b`);
    if (action === 'view-c') return navigate(`/meeting/${m.id}/c`);
    if (!UUID_RE.test(m.id)) { alert('找不到该会议，请刷新后再试。'); return; }
    try {
      if (action === 'move') {
        // 打开 modal — 替代 window.prompt UX；实际 bind/unbind 由 modal 回调里走
        setMoveModalMeeting(m);
        return;
      }
      if (action === 'archive') {
        setBusyAction('archive');
        await meetingNotesApi.archiveMeeting(m.id);
        // 默认列表只显示 active：归档后从当前列表移除
        setApiMeetings((prev) => (prev ?? []).filter((x) => x.id !== m.id));
        if (selectedId === m.id) setSelectedId(null);
      } else if (action === 'unarchive') {
        setBusyAction('unarchive');
        await meetingNotesApi.unarchiveMeeting(m.id);
        setApiMeetings((prev) => (prev ?? []).filter((x) => x.id !== m.id));
        if (selectedId === m.id) setSelectedId(null);
      } else if (action === 'delete') {
        const ok = window.confirm(`确认永久删除会议「${m.title}」？\n\n此操作将从数据库删除会议及其全部解析记录（张力 / 共识 / 决策 / 假设 / …），不可恢复。`);
        if (!ok) return;
        setBusyAction('delete');
        await meetingNotesApi.deleteMeeting(m.id);
        setApiMeetings((prev) => (prev ?? []).filter((x) => x.id !== m.id));
        if (selectedId === m.id) setSelectedId(null);
      }
    } catch (e: any) {
      alert(`操作失败：${e?.message ?? e}`);
    } finally {
      setBusyAction(null);
    }
  };

  // MoveToScopeModal 回调：bind / unbind / 关闭 + 重拉 meetings
  const handleModalBind = async (scopeId: string) => {
    const meet = moveModalMeeting;
    if (!meet) return;
    if (groupBy === 'client') {
      // 049: 相关方 = 添加语义，不解除已有绑定
      if ((meet.clientIds ?? []).includes(scopeId)) { setMoveModalMeeting(null); return; }
      try {
        setBusyAction('move');
        await meetingNotesApi.bindMeeting(scopeId, meet.id, '由 library modal 添加相关方');
        reloadLibrary();
        setMoveModalMeeting(null);
      } catch (e: any) {
        alert(`绑定失败：${e?.message ?? e}`);
      } finally {
        setBusyAction(null);
      }
      return;
    }
    const currentScopeId = meet.groups[groupBy];
    if (scopeId === currentScopeId) { setMoveModalMeeting(null); return; }
    try {
      setBusyAction('move');
      // 先解再绑（后端无原子换绑接口）
      if (currentScopeId && UUID_RE.test(currentScopeId)) {
        try { await meetingNotesApi.unbindScope(currentScopeId, meet.id); } catch { /* 旧绑可能不存在 */ }
      }
      await meetingNotesApi.bindMeeting(scopeId, meet.id, '由 library modal 移动');
      reloadLibrary();
      setMoveModalMeeting(null);
    } catch (e: any) {
      alert(`绑定失败：${e?.message ?? e}`);
    } finally {
      setBusyAction(null);
    }
  };
  const handleModalUnbind = async (scopeId?: string) => {
    const meet = moveModalMeeting;
    if (!meet) return;
    // 049: 相关方可传具体 scopeId（弹窗里逐个移除）；不传则按当前分组的单绑定
    const target = scopeId ?? meet.groups[groupBy];
    if (!target || !UUID_RE.test(target)) {
      setMoveModalMeeting(null);
      return;
    }
    try {
      setBusyAction('move');
      await meetingNotesApi.unbindScope(target, meet.id);
      reloadLibrary();
      setMoveModalMeeting(null);
    } catch (e: any) {
      alert(`解绑失败：${e?.message ?? e}`);
    } finally {
      setBusyAction(null);
    }
  };

  const groupTabs: Array<{ id: GroupKey; label: string }> = [
    { id: 'project', label: '按项目' },
    { id: 'client',  label: '按相关方' },
    { id: 'topic',   label: '按主题' },
  ];

  const groupMode = (
    <div className="ml-modes" aria-label="分组方式">
      {groupTabs.map(g => <button key={g.id} type="button" aria-pressed={groupBy === g.id}
        onClick={() => { setGroupBy(g.id); setActiveGroup(null); }}>{g.label}</button>)}
    </div>
  );
  const archiveSwitch = <button className="ml-archive" type="button" onClick={() => setShowArchived(v => !v)}>
    {showArchived ? '返回会议库' : '查看归档'}
  </button>;
  const total = apiState === 'ok' && <span className="ml-total">{visible.length} 场会议</span>;
  return (
    <div className="meeting-library" style={{
      height: '100%', minWidth: 0, display: 'grid', gridTemplateRows: isMobile ? 'minmax(0, 1fr)' : 'auto minmax(0, 1fr)',
    }}>
      {!isMobile && <header className="ml-header">
        <h1>会议库</h1>
        {groupMode}
        {archiveSwitch}
      </header>}
      <div style={{
        display: 'grid',
        gridTemplateColumns: isMobile ? 'minmax(0,1fr)' :
          (selected && !usePreviewSheet ? '220px minmax(0,1fr) 340px' : '220px minmax(0,1fr)'),
        minWidth: 0, minHeight: 0,
      }}>
        {/* 移动端通过下拉菜单切换分组。 */}
        {!isMobile && <aside style={{
          borderRight: '1px solid var(--line-2)', background: 'var(--paper-2)',
          padding: '18px 14px', overflowY: 'auto',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, padding: '0 4px' }}>
            <SectionLabel>{groupBy === 'project' ? '项目' : groupBy === 'client' ? '相关方' : '主题'}</SectionLabel>
            <button
              onClick={() => setAddingRoot(v => !v)}
              style={{ border: 0, background: 'transparent', cursor: 'pointer', color: 'var(--ink-3)', padding: 2, borderRadius: 3, display: 'flex' }}
              title="新建顶层分组"
            >
              <Icon name="plus" size={13} />
            </button>
          </div>

          {/* 顶层创建 inline 表单 */}
          {addingRoot && (
            <InlineCreateScope
              paddingLeft={8}
              onSubmit={(name) => handleAddScope(name, null)}
              onCancel={() => setAddingRoot(false)}
            />
          )}

          <button
            onClick={() => setActiveGroup(null)}
            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'none'; }}
            style={folderRowStyle(activeGroup === null)}
          >
            <Icon name="layers" size={13} />
            <span style={{ flex: 1, textAlign: 'left' }}>全部</span>
            {apiState === 'ok' && <MonoMeta>{meetingsDisplay.length}</MonoMeta>}
          </button>

          <div style={{ height: 8 }} />

          {apiState === 'ok' && tree.map(node => (
            <FolderNode key={node.id} node={node} active={activeGroup}
              onSelect={setActiveGroup} onRename={setRenaming} renaming={renaming}
              onCommitRename={handleRenameScope} onDelete={handleDeleteScope}
              onDropMeeting={handleDropMeeting}
              onAddChild={setAddingChildId}
              addingChildId={addingChildId}
              onCommitAddChild={(pid, n) => handleAddScope(n, pid)}
              onCancelAddChild={() => setAddingChildId(null)}
            />
          ))}

          <p className="ml-meta">拖动会议卡片可调整分组。</p>
        </aside>}

        <div role="region" aria-label="会议列表" style={{ minWidth: 0, overflow: 'auto', padding: isMobile ? '16px' : '22px 28px' }}>
          <div className="ml-title">
            <h2>{showArchived ? '已归档会议' : activeGroup ? findNode(tree, activeGroup)?.name ?? '所选分组' : '全部会议'}</h2>
            {isMobile ? archiveSwitch : total}
          </div>
          <MeetingSearch key={[activeGroup, groupBy, showArchived, reloadTick].join(':')}
            query={searchQuery} setQuery={setSearchQuery} meetings={grouped} />
          {isMobile && <>
            {groupMode}
            <div className="ml-filter">
              <select aria-label="筛选分组" value={activeGroup ?? ''} onChange={e => setActiveGroup(e.target.value || null)}>
                <option value="">全部{groupBy === 'project' ? '项目' : groupBy === 'client' ? '相关方' : '主题'}</option>
                {groupOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              {total}
            </div>
          </>}
          {scopeFailures.includes(groupBy) && <p role="alert">暂时无法读取分组。<button onClick={reloadLibrary}>重试</button></p>}
          {/* Sub-folders if current group has children */}
          {activeGroup && (() => {
            const node = findNode(tree, activeGroup);
            if (!node?.children) return null;
            return (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
                {node.children.map(c => (
                  <button key={c.id} onClick={() => setActiveGroup(c.id)} style={{
                    padding: '6px 12px', border: '1px solid var(--line-2)', background: 'var(--paper)',
                    borderRadius: 5, fontSize: 12, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6,
                    fontFamily: 'var(--sans)', color: 'var(--ink-2)',
                  }}>
                    <Icon name="folder" size={11} />
                    {c.name}
                    <MonoMeta style={{ fontSize: 10 }}>{c.count}</MonoMeta>
                  </button>
                ))}
              </div>
            );
          })()}

          <div className="ml-cards">
            {pagedVisible.map(m => (
              <MeetingCard key={m.id} m={m}
                active={m.id === selectedId}
                onClick={() => setSelectedId(m.id)}
                onOpen={() => navigate(`/meeting/${m.id}/a`)}
                groupName={m.groupNames[groupBy]}
                draggable={!isMobile && UUID_RE.test(m.id)}
              />
            ))}
            {visible.length === 0 && (
              <div role="status" className="ml-meta" style={{ gridColumn: '1 / -1', padding: '24px 0' }}>
                {isLoading ? '正在读取会议…' : isApiError ?
                  <>会议列表暂时无法加载。<button onClick={reloadLibrary}>重试</button></>
                  : normalizedQ ? '标题、类型或分组中无匹配项。'
                  : showArchived ? '暂无归档会议。' : activeGroup ? '这个分组里还没有会议。' : '暂无会议。'}
              </div>
            )}
          </div>

          {visible.length > PAGE_SIZE && (
            <Pager page={safePage} totalPages={totalPages} total={visible.length} pageSize={PAGE_SIZE} onChange={setPage} />
          )}
          {!showArchived && (
            <section className="library-review" aria-label="会议分组审核">
              <SuggestionReview onChange={reloadLibrary} />
              {apiScopes && !scopeFailures.length && <CandidateReview scopes={apiScopes} onChange={reloadLibrary} />}
            </section>
          )}
        </div>

        {/* Right: preview panel — desktop only; mobile uses bottom sheet below */}
        {!usePreviewSheet && selected && (
          <aside style={{ borderLeft: '1px solid var(--line-2)', background: 'var(--paper)', overflow: 'auto', padding: '22px 22px' }}>
            <PreviewPanel m={selected} onAction={handlePreviewAction} onClose={closePreview} busy={busyAction} />
          </aside>
        )}
      </div>

      {/* Mobile: preview bottom sheet */}
      {usePreviewSheet && selected && (
        <>
          <div
            onClick={closePreview}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 60 }}
          />
          <div role="dialog" aria-label="会议预览" style={{
            position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 61,
            background: 'var(--paper)',
            borderRadius: '14px 14px 0 0',
            borderTop: '1px solid var(--line-2)',
            maxHeight: '82dvh',
            overflow: 'auto',
            padding: '0 20px 32px',
            boxShadow: '0 -8px 40px rgba(0,0,0,0.22)',
          }}>
            {/* Drag handle */}
            <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 0 4px' }}>
              <div style={{ width: 40, height: 4, borderRadius: 99, background: 'var(--line)' }} />
            </div>
            <PreviewPanel m={selected} onAction={handlePreviewAction} onClose={closePreview} busy={busyAction} />
          </div>
        </>
      )}

      {/* Move-to-scope modal — 替代 window.prompt */}
      {moveModalMeeting && (
        <MoveToScopeModal
          meeting={moveModalMeeting}
          tree={tree}
          multi={groupBy === 'client'}
          currentScopeId={moveModalMeeting.groups[groupBy] && UUID_RE.test(moveModalMeeting.groups[groupBy])
            ? moveModalMeeting.groups[groupBy]
            : null}
          currentScopeIds={groupBy === 'client'
            ? (moveModalMeeting.clientIds ?? []).filter((id) => UUID_RE.test(id))
            : undefined}
          groupKindLabel={groupBy === 'project' ? '项目' : groupBy === 'client' ? '相关方' : '主题'}
          busy={busyAction === 'move'}
          onBind={handleModalBind}
          onUnbind={handleModalUnbind}
          onClose={() => setMoveModalMeeting(null)}
        />
      )}
    </div>
  );
}

export default Library;
