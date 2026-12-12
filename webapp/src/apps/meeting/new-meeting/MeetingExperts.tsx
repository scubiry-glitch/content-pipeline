import { useState, useMemo, useEffect, useRef } from 'react';
import { Icon, MonoMeta, SectionLabel } from '../../../prototype/meeting/_atoms';
import type { MeetingRunMode } from '../../../api/meetingNotes';
import { expertLibraryApi } from '../../../api/client';
import { EXPERT_API_KEYS } from '../../../hooks/useExpertApi';
import { useCachedData } from '../../../hooks/useSWRConfig';

function adaptExpertFullRow(e: Record<string, unknown>) {
  const profile = e.profile as Record<string, string> | undefined;
  const philosophy = e.philosophy as { core?: string[]; quotes?: string[] } | undefined;
  return {
    id: String(e.id),
    name: String(e.name ?? ''),
    field: String(e.domainName ?? ''),
    style: String(profile?.personality ?? profile?.title ?? ''),
    mentalModels: Array.isArray(philosophy?.core)
      ? (philosophy.core as string[])
      : Array.isArray(e.reviewDimensions)
        ? (e.reviewDimensions as string[])
        : [],
  };
}

const PRESETS_FLOW = [
  { id: 'lite', title: '精简', position: '聚焦要点，适合日常例会。' },
  { id: 'standard', title: '标准', position: '梳理依据与分歧，适合项目评审。' },
  { id: 'max', title: '深入', position: '结合多位专家的视角分析，耗时较长。' },
];

export type MnRoleId = 'people' | 'projects' | 'knowledge';

const MN_ROLE_OPTIONS: Array<{ id: MnRoleId; label: string; hint: string }> = [
  { id: 'people',    label: '人事/团队',     hint: '承诺、发言质量、沉默信号、角色轨迹' },
  { id: 'projects',  label: '项目/决策',     hint: '决策出处、假设、开放问题、风险热度' },
  { id: 'knowledge', label: '知识/认知/张力', hint: '判断、心智模型、偏差、反事实、情绪曲线、张力' },
];

/**
 * 首次加载时的默认选择（按用户配置）。expertsReady 后若 expertList 里存在这些 id，
 * 就直接预选并落 role；缺失的 role 再 fallback 到 guessRoleFromExpert。
 */
const DEFAULT_EXPERT_PICKS: Array<{ id: string; role: MnRoleId }> = [
  { id: 'E08-08', role: 'people' },     // 左晖
  { id: 'S-06',   role: 'projects' },   // 任正非
  { id: 'S-03',   role: 'projects' },   // 马斯克
  { id: 'S-40',   role: 'knowledge' },  // Andrej Karpathy
];

function guessRoleFromExpert(e: ReturnType<typeof adaptExpertFullRow>): MnRoleId {
  // 极简启发：从 field/style/mentalModels 里搜关键词，命中即给对应角色；否则默认 knowledge
  const txt = `${e.field} ${e.style} ${(e.mentalModels ?? []).join(' ')}`.toLowerCase();
  if (/团队|人事|沟通|承诺|领导|hr|管理|coaching/.test(txt)) return 'people';
  if (/决策|风险|项目|战略|财务|商业|产品/.test(txt)) return 'projects';
  return 'knowledge';
}

export function FlowExperts({ onBack, onSubmit }: {
  onBack: () => void;
  onSubmit: (body: {
    presetId: string;
    expertIds: string[];
    expertRoles: Record<MnRoleId, string[]>;
    mode: MeetingRunMode;
  }) => Promise<boolean>;
}) {
  const pageSize = 8;
  const expertsSwr = useCachedData(
    EXPERT_API_KEYS.experts(),
    () => expertLibraryApi.getExpertsFull(),
  );
  const { data: expertsPayload, isLoading: expertsLoading } = expertsSwr;

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [roleMap, setRoleMap] = useState<Record<string, MnRoleId>>({});
  const [presetId, setPresetId] = useState('standard');
  const [genMode, setGenMode] = useState<MeetingRunMode>('multi-axis');
  // Preset 卡片为多轴模式显示当前选中项。
  const usesAxisPreset = genMode === 'multi-axis';
  const [nameKeyword, setNameKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [enqueueing, setEnqueueing] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const normalizedKeyword = nameKeyword.trim().toLowerCase();

  const expertList = useMemo(() => {
    const rows = expertsPayload?.experts ?? [];
    return rows.map((e: Record<string, unknown>) => adaptExpertFullRow(e));
  }, [expertsPayload]);

  const expertsReady = !expertsLoading && expertList.length > 0;
  const defaultsApplied = useRef(false);

  const toggle = (id: string) => {
    setSelectedIds(prev => {
      if (prev.includes(id)) return prev.filter(x => x !== id);
      return [...prev, id];
    });
    setRoleMap(prev => {
      if (prev[id]) {
        const { [id]: _, ...rest } = prev;
        return rest;
      }
      const e = expertList.find(x => x.id === id);
      if (!e) return prev;
      return { ...prev, [id]: guessRoleFromExpert(e) };
    });
  };
  const setExpertRole = (id: string, role: MnRoleId) => {
    setRoleMap(prev => ({ ...prev, [id]: role }));
  };

  useEffect(() => {
    if (expertsLoading) return;
    const valid = new Set(expertList.map(e => e.id));
    setSelectedIds(prev => {
      const seen = new Set<string>();
      const next: string[] = [];
      for (const id of prev) {
        if (valid.has(id) && !seen.has(id)) {
          seen.add(id);
          next.push(id);
        }
      }
      return next.length === prev.length && next.every((v, i) => v === prev[i]) ? prev : next;
    });
    setRoleMap(prev => {
      const next: Record<string, MnRoleId> = {};
      for (const [id, role] of Object.entries(prev)) {
        if (valid.has(id)) next[id] = role;
      }
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });
  }, [expertsLoading, expertList]);

  // 按真实名单预选一次，之后尊重用户主动移除或调整角色的选择。
  useEffect(() => {
    if (!expertsReady || defaultsApplied.current) return;
    defaultsApplied.current = true;
    const roles: Record<string, MnRoleId> = { ...roleMap };
    const used = new Set(selectedIds);
    const ids = new Set(expertList.map(e => e.id));
    if (!used.size) {
      for (const pick of DEFAULT_EXPERT_PICKS) {
        if (!ids.has(pick.id)) continue;
        roles[pick.id] = pick.role;
        used.add(pick.id);
      }
    }
    for (const { id: role } of MN_ROLE_OPTIONS) {
      if (Object.values(roles).includes(role)) continue;
      const available = expertList.filter(e => !used.has(e.id));
      const candidate = available.find(e => guessRoleFromExpert(e) === role) ?? available[0];
      if (!candidate) break;
      roles[candidate.id] = role;
      used.add(candidate.id);
    }
    setSelectedIds([...used]);
    setRoleMap(roles);
  }, [expertsReady, expertList, selectedIds, roleMap]);

  const filteredExperts = useMemo(() => {
    if (!normalizedKeyword) return expertList;
    return expertList.filter(e =>
      `${e.name} ${e.id}`.toLowerCase().includes(normalizedKeyword),
    );
  }, [expertList, normalizedKeyword]);
  const totalPages = Math.max(1, Math.ceil(filteredExperts.length / pageSize));
  const pagedExperts = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredExperts.slice(start, start + pageSize);
  }, [filteredExperts, page]);

  useEffect(() => {
    setPage(1);
  }, [normalizedKeyword, expertList.length]);
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);
  const btnPrimary: React.CSSProperties = {
    padding: '9px 18px', border: '1px solid var(--ink)', background: 'var(--ink)',
    color: 'var(--paper)', borderRadius: 5, fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: 'var(--sans)',
  };

  return (
    <section className="meeting-import mn-expert-choice">
      <header>
        <h1>选择专家</h1>
        <p>可调整默认人选及分析视角，也可直接生成纪要。</p>
      </header>
      <div className="mn-expert-layout">
        <div className="mn-expert-list">
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 2 }}>
            <input
              value={nameKeyword}
              onChange={e => setNameKeyword(e.target.value)}
              aria-label="搜索专家" placeholder="按名称或编号搜索"
              style={{
                flex: 1,
                minWidth: 0,
                padding: '8px 10px',
                border: '1px solid var(--line-2)',
                borderRadius: 6,
                fontSize: 12.5,
                background: 'var(--paper)',
                color: 'var(--ink)',
                fontFamily: 'var(--sans)',
              }}
            />
            {nameKeyword.trim() && (
              <button
                type="button"
                onClick={() => setNameKeyword('')}
                style={{
                  padding: '7px 10px',
                  border: '1px solid var(--line)',
                  borderRadius: 5,
                  background: 'var(--paper)',
                  color: 'var(--ink-2)',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                清空
              </button>
            )}
            <MonoMeta>{filteredExperts.length} / {expertList.length}</MonoMeta>
          </div>
          {expertsLoading && <p role="status">正在读取专家名单…</p>}
          {expertsSwr.error && <p role="alert">专家名单读取失败。<button onClick={() => void expertsSwr.mutate()}>重新读取</button></p>}
          {pagedExperts.map(e => {
            const on = selectedIds.includes(e.id);
            return (
              <button key={e.id} aria-pressed={on} onClick={() => toggle(e.id)} style={{
                background: 'var(--paper)', border: `1px solid ${on ? 'var(--accent)' : 'var(--line-2)'}`,
                borderRadius: 8, padding: '16px 18px', cursor: 'pointer', display: 'grid',
                textAlign: 'left', gridTemplateColumns: 'minmax(0, 1fr) 24px', gap: 14, alignItems: 'center',
              }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ fontFamily: 'var(--serif)', fontSize: 15, fontWeight: 600 }}>{e.name}</div>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 2 }}>
                    {[e.field, e.style].filter(Boolean).join(' · ')}
                  </div>
                  <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {e.mentalModels.slice(0, 3).map((m, i) => (
                      <span key={i} style={{
                        fontFamily: 'var(--mono)', fontSize: 10.5, padding: '2px 7px',
                        background: 'var(--paper-2)', border: '1px solid var(--line-2)', borderRadius: 3,
                        color: 'var(--ink-2)',
                      }}>{m}</span>
                    ))}
                    {e.mentalModels.length > 3 && <MonoMeta>+{e.mentalModels.length - 3}</MonoMeta>}
                  </div>
                </div>
                <div style={{
                  width: 20, height: 20, borderRadius: 5,
                  background: on ? 'var(--accent)' : 'transparent',
                  border: on ? '1px solid var(--accent)' : '1px solid var(--line)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--paper)',
                }}>
                  {on && <Icon name="check" size={12} />}
                </div>
              </button>
            );
          })}
          {!expertsLoading && !expertsSwr.error && filteredExperts.length === 0 && (
            <p>{expertList.length === 0 ? '暂无可选专家，可以直接生成纪要。' : '没有匹配的专家，请尝试更短的关键词。'}</p>
          )}
          {totalPages > 1 && <div className="mn-import-actions">
            <MonoMeta>第 {page} / {totalPages} 页</MonoMeta>
            <button onClick={() => setPage(p => p - 1)} disabled={page <= 1}>上一页</button>
            <button onClick={() => setPage(p => p + 1)} disabled={page >= totalPages}>下一页</button>
          </div>}
        </div>

        <aside style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ background: 'var(--paper)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '16px 18px' }}>
            <SectionLabel>已选 · {selectedIds.length} 位</SectionLabel>
            <div style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 4, lineHeight: 1.5 }}>
              可分别指定人事、项目或知识视角。
            </div>
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {selectedIds.map(id => {
                const e = expertList.find(x => x.id === id);
                if (!e) return null;
                const role = roleMap[id] ?? 'knowledge';
                return (
                  <div key={id} style={{
                    display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5,
                    padding: '8px 10px', background: 'var(--paper-2)', borderRadius: 4,
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontWeight: 500 }}>{e.name.split(' · ')[0]}</span>
                      <button
                        type="button"
                        onClick={() => toggle(id)}
                        aria-label={'移除' + e.name} title="移除该专家"
                        style={{
                          marginLeft: 'auto',
                          width: 22,
                          height: 22,
                          padding: 0,
                          border: '1px solid var(--line-2)',
                          background: 'var(--paper)',
                          color: 'var(--ink-3)',
                          borderRadius: 4,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Icon name="x" size={12} />
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {MN_ROLE_OPTIONS.map(opt => {
                        const active = role === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            title={opt.hint}
                            onClick={() => setExpertRole(id, opt.id)}
                            style={{
                              padding: '4px 8px',
                              borderRadius: 4,
                              border: active ? '1px solid var(--accent)' : '1px solid var(--line-2)',
                              background: active ? 'var(--accent-soft)' : 'var(--paper)',
                              color: active ? 'oklch(0.35 0.1 40)' : 'var(--ink-2)',
                              fontSize: 11.5,
                              fontFamily: 'var(--sans)',
                              cursor: 'pointer',
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div style={{ background: 'var(--paper)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '16px 18px' }}>
            <SectionLabel>分析方式</SectionLabel>
            <div className="mn-expert-mode">
              <select value={genMode} aria-label="分析方式" onChange={e => setGenMode(e.target.value as MeetingRunMode)}>
                <option value="multi-axis">分视角分析</option>
                <option value="claude-cli">深度分析 · Claude CLI</option>
                <option value="api-oneshot">一次生成 · API</option>
                <option value="staged">分层分析</option>
              </select>
              {usesAxisPreset && PRESETS_FLOW.map(p => (
                <button key={p.id} aria-pressed={p.id === presetId} onClick={() => setPresetId(p.id)}>
                  <strong>{p.title}</strong><span>{p.position}</span>
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 'auto' }}>
            <button disabled={enqueueing} onClick={onBack} style={{
              padding: '9px 14px', border: '1px solid var(--line)', background: 'var(--paper)',
              color: 'var(--ink-2)', borderRadius: 5, fontSize: 13, cursor: 'pointer', fontFamily: 'var(--sans)',
            }}>← 返回</button>
            <button
              style={{ ...btnPrimary, flex: 1, ...(enqueueing ? { opacity: 0.7, cursor: 'not-allowed' } : {}) }}
              disabled={enqueueing}
              onClick={async () => {
                setEnqueueing(true);
                setSubmitError(null);
                // 聚合已选专家 → 角色 id 列表
                const expertRoles: Record<MnRoleId, string[]> = { people: [], projects: [], knowledge: [] };
                for (const id of selectedIds) {
                  const role = roleMap[id];
                  if (role) expertRoles[role].push(id);
                }
                const ok = await onSubmit({
                  presetId,
                  expertIds: selectedIds,
                  expertRoles,
                  mode: genMode,
                });
                setEnqueueing(false);
                if (!ok) setSubmitError('提交失败，请检查会议资料后重试。');
              }}
            >{enqueueing ? '正在提交…' : '生成会议纪要'}</button>
          </div>
          {submitError && (
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--ink-3)' }}>
              {submitError}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}
