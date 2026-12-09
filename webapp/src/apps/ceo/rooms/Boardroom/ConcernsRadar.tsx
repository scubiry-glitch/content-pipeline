// Boardroom · ① 董事关切雷达 + 董事名单维护 + 关切状态流转（已回应 / 归档）
// 移除了写死的 PE 基金 5 维示意多边形，改用真实按董事聚合的关切分布条，并打通董事 CRUD 与关切闭环。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { DIRECTOR_CARDS, type DirectorCard } from './_boardroomFixtures';
import { EmptyHint } from '../_shared/DataState';
import { useForceMock } from '../../../../prototype/meeting/_mockToggle';
import { useGlobalScope } from '../../shared/GlobalScopeFilter';
import { buildScopeQuery } from '../../_apiAdapters';

interface ApiConcern {
  id: string;
  director_id: string;
  director_name: string | null;
  director_role: string | null;
  topic: string;
  status: 'pending' | 'answered' | 'superseded' | string;
  raised_count: number;
  raised_at: string | null;
}

interface DirectorItem {
  id: string;
  name: string;
  role: string | null;
  weight: number | string;
}

interface RadarGroup {
  directorId: string;
  name: string;
  role: string;
  topConcernId: string;
  topStatus: string;
  pendingCount: number;
  totalRaised: number;
  topic: string;
  warn: boolean;
  calm: boolean;
}

interface Props {
  cards?: DirectorCard[];
  onChanged?: () => void;
}

function adaptToGroups(items: ApiConcern[]): RadarGroup[] {
  const byDir = new Map<string, ApiConcern[]>();
  for (const c of items) {
    const key = c.director_id || 'unknown';
    const arr = byDir.get(key) ?? [];
    arr.push(c);
    byDir.set(key, arr);
  }
  const groups: RadarGroup[] = [];
  for (const [directorId, arr] of byDir.entries()) {
    arr.sort((a, b) => {
      const pa = a.status === 'pending' ? 1 : 0;
      const pb = b.status === 'pending' ? 1 : 0;
      if (pb !== pa) return pb - pa;
      return (b.raised_count ?? 0) - (a.raised_count ?? 0);
    });
    const top = arr[0];
    if (!top) continue;
    const totalRaised = arr.reduce((sum, c) => sum + (c.raised_count ?? 1), 0);
    const pendingCount = arr.filter((c) => c.status === 'pending').length;
    const isResolved = arr.every((c) => c.status === 'answered' || c.status === 'superseded');
    groups.push({
      directorId,
      name: top.director_name ?? '匿名董事',
      role: top.director_role ?? '',
      topConcernId: top.id,
      topStatus: top.status,
      pendingCount,
      totalRaised,
      topic: top.topic,
      warn: pendingCount > 0 && totalRaised >= 2,
      calm: isResolved,
    });
  }
  groups.sort((a, b) => b.pendingCount - a.pendingCount || b.totalRaised - a.totalRaised);
  return groups.slice(0, 8);
}

/** 读取服务端返回的错误原因，避免界面只显示「更新失败」 */
async function readServerError(res: Response): Promise<string> {
  try {
    const d = (await res.json()) as { error?: unknown; message?: unknown };
    const detail = typeof d?.error === 'string' ? d.error : typeof d?.message === 'string' ? d.message : '';
    return detail ? `：${detail}` : '';
  } catch {
    return '';
  }
}

export function ConcernsRadar({ cards: propCards, onChanged }: Props) {
  const forceMock = useForceMock();
  const { scopeIds } = useGlobalScope();
  const scopeKey = scopeIds.join(',');
  const [items, setItems] = useState<ApiConcern[] | null>(null);
  const [counts, setCounts] = useState<{ pending: number; answered: number; superseded: number } | null>(null);
  const [degraded, setDegraded] = useState<{ items: boolean; counts: boolean }>({ items: false, counts: false });
  const [includeResolved, setIncludeResolved] = useState(false);
  const [directors, setDirectors] = useState<DirectorItem[]>([]);
  const [managerOpen, setManagerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<'ok' | 'err'>('ok');

  const load = useCallback(() => {
    if (forceMock || (propCards && propCards.length > 0)) return;
    const baseQ = buildScopeQuery(scopeIds);
    const sep = baseQ ? '&' : '?';
    const resParam = includeResolved ? `${sep}includeResolved=1` : '';
    Promise.all([
      fetch(`/api/v1/ceo/boardroom/concerns${baseQ}${resParam}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/v1/ceo/boardroom/directors${baseQ}`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([cData, dData]) => {
      if (cData === null) {
        // 请求失败或非 2xx：必须与「真实空数据」区分开
        setItems([]);
        setCounts(null);
        setDegraded({ items: true, counts: true });
      } else {
        setItems(Array.isArray(cData.items) ? (cData.items as ApiConcern[]) : []);
        setCounts(cData.counts ?? null);
        setDegraded({
          items: cData.itemsDegraded === true || !Array.isArray(cData.items),
          counts: cData.counts == null,
        });
      }
      setDirectors(Array.isArray(dData?.items) ? (dData.items as DirectorItem[]) : []);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, forceMock, propCards, includeResolved]);

  useEffect(() => {
    load();
  }, [load]);

  const handleConcernStatus = async (id: string, status: 'answered' | 'superseded') => {
    setBusyId(id);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/ceo/boardroom/concerns/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error(`更新失败（HTTP ${res.status}）${await readServerError(res)}`);
      setNoticeTone('ok');
      setNotice(status === 'answered' ? '已标记该关切为「已回应」' : '已归档该关切');
      load();
      onChanged?.();
    } catch (e: any) {
      setNoticeTone('err');
      setNotice(`操作失败：${e?.message ?? '请稍后重试'}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveDirector = async (id: string) => {
    if (!editName.trim()) return;
    setBusyId(id);
    try {
      const res = await fetch(`/api/v1/ceo/boardroom/directors/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: editName.trim(), role: editRole.trim() || null }),
      });
      if (res.ok) {
        setEditingId(null);
        setNoticeTone('ok');
        setNotice(`已更新董事「${editName.trim()}」`);
        load();
        onChanged?.();
      } else {
        setNoticeTone('err');
        setNotice(`保存失败（HTTP ${res.status}）${await readServerError(res)}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleAddDirector = async () => {
    if (!newName.trim()) return;
    setBusyId('new');
    try {
      const res = await fetch('/api/v1/ceo/boardroom/directors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName.trim(), role: newRole.trim() || null }),
      });
      if (res.ok) {
        setNewName('');
        setNewRole('');
        setNoticeTone('ok');
        setNotice(`已新增汇报对象「${newName.trim()}」`);
        load();
        onChanged?.();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteDirector = async (id: string, name: string) => {
    setBusyId(id);
    try {
      const res = await fetch(`/api/v1/ceo/boardroom/directors/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        setNoticeTone('ok');
        setNotice(`已删除「${name}」`);
        load();
        onChanged?.();
      } else {
        setNoticeTone('err');
        setNotice(`删除失败（HTTP ${res.status}）${await readServerError(res)}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const groups = useMemo<RadarGroup[]>(() => {
    if (propCards && propCards.length > 0) {
      return propCards.map((c, i) => ({
        directorId: `prop-${i}`,
        name: c.name,
        role: c.role,
        topConcernId: '',
        topStatus: c.calm ? 'answered' : 'pending',
        pendingCount: c.calm ? 0 : 1,
        totalRaised: 1,
        topic: c.text,
        warn: Boolean(c.warn),
        calm: Boolean(c.calm),
      }));
    }
    if (forceMock) {
      return DIRECTOR_CARDS.map((c, i) => ({
        directorId: `mock-${i}`,
        name: c.name,
        role: c.role,
        topConcernId: '',
        topStatus: c.calm ? 'answered' : 'pending',
        pendingCount: c.calm ? 0 : 2,
        totalRaised: 2,
        topic: c.text,
        warn: Boolean(c.warn),
        calm: Boolean(c.calm),
      }));
    }
    if (!items || items.length === 0) return [];
    return adaptToGroups(items);
  }, [propCards, forceMock, items]);

  const maxCount = Math.max(1, ...groups.map((g) => g.pendingCount || g.totalRaised));

  return (
    <div>
      {/* 顶部控制栏：待回应/全部切换 + 董事名单维护 */}
      {!forceMock && (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11.5 }}>
            <button
              type="button"
              onClick={() => setIncludeResolved(false)}
              style={{
                padding: '3px 9px',
                borderRadius: 4,
                border: `1px solid ${!includeResolved ? '#D4A84B' : 'rgba(212,168,75,0.25)'}`,
                background: !includeResolved ? 'rgba(212,168,75,0.18)' : 'transparent',
                color: '#F0E8D6',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              待回应 ({counts ? counts.pending : '—'})
            </button>
            <button
              type="button"
              onClick={() => setIncludeResolved(true)}
              style={{
                padding: '3px 9px',
                borderRadius: 4,
                border: `1px solid ${includeResolved ? '#D4A84B' : 'rgba(212,168,75,0.25)'}`,
                background: includeResolved ? 'rgba(212,168,75,0.18)' : 'transparent',
                color: 'rgba(240,232,214,0.8)',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              全部 (已回应 {counts ? counts.answered : '—'} · 归档 {counts ? counts.superseded : '—'})
            </button>
          </div>
          <button
            type="button"
            onClick={() => setManagerOpen((v) => !v)}
            style={{
              padding: '3px 10px',
              borderRadius: 4,
              border: '1px solid rgba(212,168,75,0.45)',
              background: managerOpen ? 'rgba(212,168,75,0.22)' : 'transparent',
              color: '#D4A84B',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            {managerOpen ? '收起名单维护' : `维护董事/汇报对象 (${directors.length})`}
          </button>
        </div>
      )}

      {notice && (
        <div
          style={{
            marginBottom: 10,
            padding: '6px 10px',
            borderRadius: 4,
            background: noticeTone === 'err' ? 'rgba(196,106,80,0.16)' : 'rgba(106,154,92,0.16)',
            border: `1px solid ${noticeTone === 'err' ? 'rgba(196,106,80,0.45)' : 'rgba(106,154,92,0.45)'}`,
            color: noticeTone === 'err' ? '#FFB89A' : '#A6CC9A',
            fontSize: 11.5,
          }}
        >
          {notice}
        </div>
      )}

      {/* 查询失败必须可区分：不能把「查不到」显示成「0 / 暂无」 */}
      {(degraded.items || degraded.counts) && (
        <div style={{ marginBottom: 10, padding: '6px 10px', borderRadius: 4, background: 'rgba(196,106,80,0.12)', border: '1px solid rgba(196,106,80,0.4)', color: '#FFB89A', fontSize: 11.5 }}>
          {degraded.items && degraded.counts
            ? '关切列表与计数查询失败'
            : degraded.items
              ? '关切列表查询失败'
              : '关切计数查询失败，数字暂不可用'}
          ，请稍后重试
        </div>
      )}

      {/* 董事/汇报对象维护面板（可一键把 Demo 占位人名改成真实汇报对象） */}
      {managerOpen && (
        <div style={{ marginBottom: 14, padding: '12px 14px', background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(212,168,75,0.3)', borderRadius: 4 }}>
          <div style={{ fontSize: 12, color: '#D4A84B', marginBottom: 8 }}>
            维护真实董事 / 汇报对象（改名会保留既有会议关切记录）
          </div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="新增姓名（如：某董事长 / 投委会）"
              style={{ flex: 1, padding: '5px 8px', borderRadius: 3, border: '1px solid rgba(212,168,75,0.3)', background: '#1A1410', color: '#F0E8D6', fontSize: 12 }}
            />
            <input
              value={newRole}
              onChange={(e) => setNewRole(e.target.value)}
              placeholder="角色（如：董事长 / 投资人）"
              style={{ width: 130, padding: '5px 8px', borderRadius: 3, border: '1px solid rgba(212,168,75,0.3)', background: '#1A1410', color: '#F0E8D6', fontSize: 12 }}
            />
            <button
              type="button"
              disabled={busyId === 'new' || !newName.trim()}
              onClick={() => void handleAddDirector()}
              style={{ padding: '5px 12px', borderRadius: 3, border: 'none', background: '#D4A84B', color: '#1A1410', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
            >
              + 添加
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {directors.map((d) => (
              <div key={d.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '5px 8px', background: 'rgba(212,168,75,0.05)', borderRadius: 3, fontSize: 12 }}>
                {editingId === d.id ? (
                  <>
                    <input
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      style={{ flex: 1, padding: '3px 6px', borderRadius: 3, border: '1px solid #D4A84B', background: '#1A1410', color: '#F0E8D6', fontSize: 12 }}
                    />
                    <input
                      value={editRole}
                      onChange={(e) => setEditRole(e.target.value)}
                      placeholder="角色"
                      style={{ width: 110, padding: '3px 6px', borderRadius: 3, border: '1px solid #D4A84B', background: '#1A1410', color: '#F0E8D6', fontSize: 12 }}
                    />
                    <button type="button" onClick={() => void handleSaveDirector(d.id)} style={{ padding: '2px 8px', borderRadius: 3, border: 'none', background: '#D4A84B', color: '#1A1410', fontSize: 11, cursor: 'pointer' }}>保存</button>
                    <button type="button" onClick={() => setEditingId(null)} style={{ padding: '2px 8px', borderRadius: 3, border: '1px solid rgba(240,232,214,0.3)', background: 'transparent', color: '#F0E8D6', fontSize: 11, cursor: 'pointer' }}>取消</button>
                  </>
                ) : (
                  <>
                    <span>
                      <b>{d.name}</b>
                      {d.role && <span style={{ opacity: 0.6, marginLeft: 6 }}>· {d.role}</span>}
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => { setEditingId(d.id); setEditName(d.name); setEditRole(d.role ?? ''); }}
                        style={{ padding: '2px 8px', borderRadius: 3, border: '1px solid rgba(212,168,75,0.35)', background: 'transparent', color: '#D4A84B', fontSize: 11, cursor: 'pointer' }}
                      >
                        改名/角色
                      </button>
                      <button
                        type="button"
                        disabled={busyId === d.id}
                        onClick={() => void handleDeleteDirector(d.id, d.name)}
                        style={{ padding: '2px 8px', borderRadius: 3, border: '1px solid rgba(196,106,80,0.4)', background: 'transparent', color: '#FFB89A', fontSize: 11, cursor: 'pointer' }}
                      >
                        删除
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {groups.length === 0 ? (
        <EmptyHint>
          {items === null ? '加载中…' : degraded.items ? '关切查询失败，请稍后重试' : '当前筛选下没有待回应的董事关切'}
        </EmptyHint>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* 真实关切分布条（替代原 PE 基金写死多边形） */}
          <div style={{ padding: '10px 12px', background: 'rgba(212,168,75,0.04)', border: '1px solid rgba(212,168,75,0.16)', borderRadius: 4 }}>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 9.5, color: 'rgba(240,232,214,0.55)', marginBottom: 8 }}>
              按人物汇总待回应关切分布（实测）
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {groups.map((g, idx) => (
                <div key={`${g.directorId}-${idx}`} style={{ display: 'grid', gridTemplateColumns: '90px 1fr 54px', gap: 8, alignItems: 'center', fontSize: 11.5 }}>
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#F0E8D6' }}>{g.name}</span>
                  <div style={{ height: 6, background: 'rgba(240,232,214,0.08)', borderRadius: 3, overflow: 'hidden' }}>
                    <div style={{ width: `${Math.max(6, ((g.pendingCount || g.totalRaised) / maxCount) * 100)}%`, height: '100%', background: g.warn ? '#D4A84B' : '#8C8275', borderRadius: 3 }} />
                  </div>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: g.warn ? '#D4A84B' : 'rgba(240,232,214,0.55)', textAlign: 'right' }}>
                    {g.pendingCount} 待办
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 关切卡片 + 就地回应/归档 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {groups.map((d, idx) => (
              <div
                key={`${d.directorId}-${idx}`}
                style={{
                  padding: '10px 12px',
                  background: d.warn
                    ? 'rgba(212,168,75,0.08)'
                    : d.calm
                    ? 'rgba(140,130,117,0.05)'
                    : 'rgba(0,0,0,0.15)',
                  border: d.warn ? '1px solid rgba(212,168,75,0.4)' : '1px solid rgba(140,130,117,0.2)',
                  borderLeft: d.warn ? '3px solid #D4A84B' : '3px solid rgba(140,130,117,0.4)',
                  borderRadius: '0 3px 3px 0',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4, gap: 8 }}>
                  <span style={{ fontFamily: 'var(--serif)', fontSize: 13.5, color: '#F0E8D6' }}>
                    <b>{d.name}</b>
                    {d.role && <span style={{ opacity: 0.6, marginLeft: 6 }}>· {d.role}</span>}
                  </span>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: d.warn ? '#D4A84B' : 'rgba(240,232,214,0.55)' }}>
                    {d.totalRaised} 次 · {d.calm ? '已闭环' : `${d.pendingCount} 待回应`}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'rgba(240,232,214,0.78)', lineHeight: 1.55, fontStyle: 'italic' }}>
                  {d.topic}
                </div>
                {!forceMock && d.topConcernId && d.topStatus === 'pending' && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
                    <button
                      type="button"
                      disabled={busyId === d.topConcernId}
                      onClick={() => void handleConcernStatus(d.topConcernId, 'answered')}
                      style={{ padding: '2px 8px', fontSize: 11, borderRadius: 3, border: '1px solid rgba(106,154,92,0.5)', background: 'rgba(106,154,92,0.14)', color: '#A6CC9A', cursor: 'pointer' }}
                    >
                      ✓ 标记已回应
                    </button>
                    <button
                      type="button"
                      disabled={busyId === d.topConcernId}
                      onClick={() => void handleConcernStatus(d.topConcernId, 'superseded')}
                      style={{ padding: '2px 8px', fontSize: 11, borderRadius: 3, border: '1px solid rgba(240,232,214,0.25)', background: 'transparent', color: 'rgba(240,232,214,0.65)', cursor: 'pointer' }}
                    >
                      归档
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
