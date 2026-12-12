// webapp/src/apps/knowledge/KbStorylineEnhancements.tsx
// P0-1 故事线详情增强组件（严格遵循 /kb 主题 CSS token，兼容宣纸/夜墨与移动端）：
// 1. 故事线综述（GET/POST /knowledge/storylines/:key/summary，带原文引用与配额状态）
// 2. 成员增删管理器（搜索可见来源并纳入/移出本线，走 PATCH /members）
// 3. 信息图按证据勾选面板（最多 20 条成员 + 商密 auditId 二次确认 + 确定性 SVG 兜底）
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  sourceLabels,
  storiesApi,
  type InfographicResponse,
  type StoryContext,
  type StoryNode,
  type StorySummary,
  type SummaryEvidence,
} from './storiesApi';
import { cleanDisplayTitle, sanitizeEvidenceWithCount } from './evidenceNoise';
import { knowledgeApi, type PivotSource } from './knowledgeApi';

const SUMMARY_SECTION_TITLES: Record<'judgments' | 'conclusions' | 'facts' | 'fiveW2H' | 'checks', string> = {
  judgments: '判断',
  conclusions: '共识与结论',
  facts: '关键事实与原文摘录',
  fiveW2H: '5W2H',
  checks: '事实核查',
};

const FIELD_LABELS: Record<string, string> = {
  who: '谁',
  what: '做什么',
  when: '何时',
  where: '何地',
  why: '为什么',
  how: '如何做',
  howMuch: '多少',
  verified: '已核实',
  unverified: '待核查',
  questionable: '存疑',
  disputed: '有争议',
};

const SUMMARY_STATUS_TEXT: Record<StorySummary['status'], string> = {
  evidence: '待生成',
  generated: '已生成',
  cached: '已生成（缓存）',
  disabled: '未开启综述',
  limited: '今日额度已用完',
  empty: '暂无可用证据',
  in_flight: '生成中…',
  failed: '生成失败',
  changed: '资料已变更',
};

const INFOGRAPHIC_STATUS_TEXT: Record<string, string> = {
  disabled: '本工作区尚未开启出图',
  unconfigured: '出图服务尚未配置',
  limited: '今日出图额度已用完',
  in_flight: '生成中…',
  failed: '生成失败',
  changed: '所选材料已变化，请重新核对',
  generated: '已生成',
  cached: '已生成（缓存）',
};

const MAX_INFOGRAPHIC_MEMBERS = 20;

const panelBox: React.CSSProperties = {
  border: '1px solid var(--kb-line)',
  borderRadius: 10,
  padding: 16,
  background: 'var(--kb-surface)',
};

const subCard: React.CSSProperties = {
  border: '1px solid var(--kb-line-soft)',
  borderRadius: 8,
  padding: '10px 12px',
  background: 'var(--kb-surface-2)',
};

function CitationList({
  items,
  basePath,
  scopeId,
}: {
  items: SummaryEvidence[];
  basePath: string;
  scopeId?: string;
}) {
  const [limit, setLimit] = useState(4);
  // 展示层净化：过滤编号行、标题复读与跨来源固定页眉（不改 API / 落库数据）；过滤量透明展示
  const { items: visible, removed: noiseRemoved } = useMemo(() => sanitizeEvidenceWithCount(items), [items]);
  if (!visible.length) {
    return <div style={{ fontSize: 12.5, color: 'var(--kb-ink-3)' }}>暂无可引用的记录。</div>;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {visible.slice(0, limit).map((item, i) => {
        const q = new URLSearchParams({ kind: item.source.kind });
        if (scopeId) q.set('scopeId', scopeId);
        const to = `${basePath}/nodes/${encodeURIComponent(item.source.id)}?${q}`;
        return (
          <div key={i} style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--kb-ink)' }}>
            <span
              style={{
                display: 'inline-block',
                fontSize: 11,
                padding: '1px 6px',
                borderRadius: 4,
                background: 'var(--kb-accent-soft)',
                color: 'var(--kb-accent)',
                marginRight: 6,
                fontWeight: 600,
              }}
            >
              {FIELD_LABELS[item.label] ?? item.label}
            </span>
            <span>{item.text}</span>
            {item.detail && (
              <div style={{ fontSize: 12, color: 'var(--kb-ink-2)', marginTop: 2 }}>{item.detail}</div>
            )}
            <Link
              to={to}
              style={{ marginLeft: 6, fontSize: 12, color: 'var(--kb-accent)', textDecoration: 'none' }}
            >
              {cleanDisplayTitle(item.source.title, item.source.id)} ↗
            </Link>
          </div>
        );
      })}
      {visible.length > limit && (
        <button
          type="button"
          onClick={() => setLimit((n) => n + 16)}
          style={{
            alignSelf: 'flex-start',
            fontSize: 12,
            padding: '3px 9px',
            border: '1px solid var(--kb-line)',
            background: 'var(--kb-surface)',
            color: 'var(--kb-ink-2)',
            cursor: 'pointer',
          }}
        >
          查看更多引用（剩余 {visible.length - limit} 条）
        </button>
      )}
      {noiseRemoved > 0 && (
        <span style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)' }} title="纯编号行、页眉复读等噪声行已折叠，原始数据与溯源链接保留">
          已折叠 {noiseRemoved} 行噪声原文
        </span>
      )}
    </div>
  );
}

function readSummary(value: StorySummary): StorySummary {
  if (!value?.coverage || !Number.isFinite(value.coverage.available) || !Number.isFinite(value.coverage.members) ||
      !value.sections || Object.values(value.sections).some(v => !Array.isArray(v))) {
    throw new Error('综述数据不完整');
  }
  return value;
}

/** 1. 故事线综述卡片（读取预计算 + 按需触发模型综述 + 原文引用展开） */
export function KbStorylineSummaryCard({
  ctx,
  lineKey,
  basePath,
}: {
  ctx: StoryContext;
  lineKey: string;
  basePath: string;
}) {
  const [data, setData] = useState<StorySummary | null>(null);
  const [revision, retry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setData(null);
    setError(null);
    storiesApi
      .summary(ctx, lineKey, 'GET', controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setData(readSummary(res.data));
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e instanceof Error ? e.message : e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [ctx.workspaceId, ctx.scopeId, ctx.source, lineKey, revision]);

  const handleGenerate = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await storiesApi.summary(ctx, lineKey, 'POST');
      setData(readSummary(res.data));
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section style={panelBox} aria-label="故事线综述">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div>
          <h2 style={{ fontSize: 15, margin: '0 0 2px' }}>故事线综述</h2>
          {data && (
            <div style={{ fontSize: 12, color: 'var(--kb-ink-3)' }}>
              覆盖 {data.coverage.available}/{data.coverage.members} 份证据 · {SUMMARY_STATUS_TEXT[data.status]}
            </div>
          )}
        </div>
        <button
          type="button"
          disabled={busy || loading}
          onClick={() => void handleGenerate()}
          style={{
            padding: '6px 12px',
            fontSize: 12.5,
            fontWeight: 600,
            border: '1px solid var(--kb-accent)',
            background: 'var(--kb-accent-soft)',
            color: 'var(--kb-accent)',
            cursor: busy ? 'default' : 'pointer',
          }}
        >
          {busy ? '生成中…' : '生成综述'}
        </button>
      </div>

      {error && (
        <div role="alert" style={{ fontSize: 12.5, color: 'var(--kb-rose)', marginBottom: 10 }}>
          {data ? '综述生成失败，已保留上一次结果。' : '暂时无法读取综述。'}
          <button type="button" disabled={busy} onClick={() => retry(n => n + 1)}>重试</button>
        </div>
      )}
      {loading && !data && <div style={{ fontSize: 13, color: 'var(--kb-ink-3)' }}>加载综述证据中…</div>}

      {data && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {data.synthesis?.goal && !data.goal?.confirmed && (
            <div style={subCard}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--kb-amber)', marginBottom: 4 }}>
                目标建议（待确认）
              </div>
              <div style={{ fontSize: 13, color: 'var(--kb-ink)' }}>{data.synthesis.goal.text}</div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(280px, 100%), 1fr))', gap: 10 }}>
            {(Object.keys(SUMMARY_SECTION_TITLES) as Array<keyof typeof SUMMARY_SECTION_TITLES>).map((key) => {
              const items = data.sections[key] ?? [];
              const synth =
                key === 'judgments'
                  ? data.synthesis?.judgment
                  : key === 'conclusions'
                    ? data.synthesis?.conclusion
                    : null;
              return (
                <div key={key} style={subCard}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <strong style={{ fontSize: 13, color: 'var(--kb-ink)' }}>
                      {SUMMARY_SECTION_TITLES[key]}
                    </strong>
                    <span style={{ fontSize: 11, color: 'var(--kb-ink-3)' }}>{items.length} 条依据</span>
                  </div>
                  {synth && (
                    <div style={{ fontSize: 13, color: 'var(--kb-ink)', marginBottom: 8, lineHeight: 1.55 }}>
                      {synth.text}
                    </div>
                  )}
                  <CitationList items={items} basePath={basePath} scopeId={ctx.scopeId} />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

/** 2. 故事线成员纳入表单（按类型搜索可见来源并一键纳入本线） */
export function KbStorylineMemberAdder({
  ctx,
  lineKey,
  onChanged,
}: {
  ctx: StoryContext;
  lineKey: string;
  onChanged: () => void;
}) {
  const [kind, setKind] = useState<PivotSource>('document');
  const [search, setSearch] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [candidates, setCandidates] = useState<Array<{ kind: PivotSource; id: string; title: string }>>([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setCandidates([]);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    storiesApi
      .candidates(ctx, kind, q, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setCandidates(res.data.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCandidates([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    return () => controller.abort();
  }, [ctx.workspaceId, ctx.scopeId, kind, search]);

  const handleInclude = async () => {
    const trimmed = sourceId.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await storiesApi.save(ctx, lineKey, 'members', { kind, id: trimmed, included: true });
      setSourceId('');
      setSearch('');
      setCandidates([]);
      setMsg('已将该来源纳入本故事线（已持久化人工决定）。');
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ ...subCard, marginBottom: 14 }}>
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8, color: 'var(--kb-ink, #111827)' }}>
        纳入新成员到本故事线
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select
          aria-label="来源类型"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as PivotSource);
            setSourceId('');
          }}
          style={{ fontSize: 12.5, padding: '6px 8px' }}
        >
          {(Object.entries(sourceLabels) as Array<[PivotSource, string]>).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="查找可见来源"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="输入关键词搜索可见来源…"
          style={{ flex: '1 1 200px', fontSize: 12.5, padding: '6px 10px' }}
        />
        <input
          aria-label="来源 ID"
          value={sourceId}
          onChange={(e) => setSourceId(e.target.value)}
          placeholder="或直接填入来源 ID"
          style={{ flex: '1 1 180px', fontSize: 12.5, padding: '6px 10px' }}
        />
        <button
          type="button"
          disabled={busy || !sourceId.trim()}
          onClick={() => void handleInclude()}
          style={{
            padding: '6px 12px',
            fontSize: 12.5,
            fontWeight: 600,
            border: '1px solid var(--kb-accent, #2563eb)',
            background: 'var(--kb-accent, #2563eb)',
            color: 'var(--kb-on-accent, #ffffff)',
            cursor: busy || !sourceId.trim() ? 'not-allowed' : 'pointer',
          }}
        >
          {busy ? '纳入中…' : '+ 纳入本线'}
        </button>
      </div>

      {searching && <div style={{ fontSize: 12, color: 'var(--kb-ink-3, #6b7280)', marginTop: 6 }}>搜索可见来源中…</div>}
      {!searching && candidates.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
          {candidates.slice(0, 10).map((c) => (
            <button
              key={`${c.kind}:${c.id}`}
              type="button"
              onClick={() => {
                setSourceId(c.id);
                setSearch('');
                setCandidates([]);
              }}
              style={{
                fontSize: 12,
                padding: '3px 8px',
                border: '1px solid var(--kb-line, #d1d5db)',
                background: 'var(--kb-surface, #ffffff)',
                color: 'var(--kb-ink, #111827)',
                cursor: 'pointer',
              }}
            >
              {c.title || c.id}
            </button>
          ))}
        </div>
      )}
      {msg && <div role="status" style={{ fontSize: 12, color: 'var(--kb-sage, #047857)', marginTop: 6 }}>{msg}</div>}
      {err && <div role="alert" style={{ fontSize: 12, color: 'var(--kb-rose, #b91c1c)', marginTop: 6 }}>{err}</div>}
    </div>
  );
}

/** 3. 信息图按证据勾选面板（最多 20 项 + 商密 auditId 二次确认 + SVG 兜底） */
export function KbStorylineInfographicPanel({
  ctx,
  lineKey,
  label,
  members,
  onClose,
}: {
  ctx: StoryContext;
  lineKey: string;
  label: string;
  members: Array<{ kind: PivotSource; id: string; title?: string; at?: string | null }>;
  onClose: () => void;
}) {
  const memberKey = (m: { kind: PivotSource; id: string }) => `${m.kind}:${m.id}`;
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(members.slice(0, MAX_INFOGRAPHIC_MEMBERS).map(memberKey)),
  );
  const [result, setResult] = useState<InfographicResponse | null>(null);
  const [fallbackSvg, setFallbackSvg] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const reqRef = useRef<AbortController>();
  // 同一组证据的出图结果缓存：换选后若命中则直接展示，不必重新排队
  const cacheRef = useRef<Map<string, InfographicResponse>>(new Map());

  useEffect(() => () => reqRef.current?.abort(), []);

  const signature = useMemo(
    () =>
      members
        .filter((m) => selected.has(memberKey(m)))
        .map(memberKey)
        .sort()
        .join('|'),
    [members, selected],
  );

  // 生成中：每 3 秒轮询一次远程出图任务
  useEffect(() => {
    if (result?.status !== 'in_flight' || !result.jobId) return;
    let cancelled = false;
    const jobId = result.jobId;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      storiesApi
        .infographicJob(ctx, lineKey, jobId, controller.signal)
        .then((next) => {
          if (cancelled || controller.signal.aborted) return;
          if (next.status !== 'in_flight') {
            setResult(next);
            if (next.image) cacheRef.current.set(signature, next);
            // 任务收尾：停止计时
            setStartedAt(null);
            window.clearInterval(timer);
          }
        })
        .catch(() => {
          // 瞬时网络抖动不中断轮询，等待下一次 tick
        });
    }, 3000);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [ctx, lineKey, result?.status, result?.jobId, signature]);

  // 生成中显示已等待时长
  useEffect(() => {
    if (startedAt == null) return;
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const applySelection = useCallback(
    (next: Set<string>) => {
      setSelected(next);
      setFallbackSvg(null);
      setError(null);
      setZoomed(false);
      setStartedAt(null);
      setElapsed(0);
      const sig = members
        .filter((m) => next.has(memberKey(m)))
        .map(memberKey)
        .sort()
        .join('|');
      // 命中缓存：直接展示上次结果
      setResult(cacheRef.current.get(sig) ?? null);
    },
    [members],
  );

  const toggle = useCallback(
    (k: string) => {
      const next = new Set(selected);
      if (next.has(k)) next.delete(k);
      else if (next.size < MAX_INFOGRAPHIC_MEMBERS) next.add(k);
      applySelection(next);
    },
    [selected, applySelection],
  );

  const toggleGroup = useCallback(
    (kind: PivotSource) => {
      const keys = members.filter((m) => m.kind === kind).map(memberKey);
      const allOn = keys.every((k) => selected.has(k));
      const next = new Set(selected);
      if (allOn) keys.forEach((k) => next.delete(k));
      else {
        for (const k of keys) {
          if (next.size >= MAX_INFOGRAPHIC_MEMBERS) break;
          next.add(k);
        }
      }
      applySelection(next);
    },
    [members, selected, applySelection],
  );

  const generateModelImage = async (confirm = false) => {
    if (busy || !selected.size) return;
    reqRef.current?.abort();
    const controller = new AbortController();
    reqRef.current = controller;
    const approval =
      confirm && result?.gate?.auditId ? { auditId: result.gate.auditId, reason: reason.trim() } : undefined;
    setBusy(true);
    setError(null);
    setFallbackSvg(null);
    setStartedAt(Date.now());
    setElapsed(0);
    // 首次响应仍是 in_flight 时，计时交给轮询，finally 不清零
    let keepTiming = false;
    try {
      const picked = members
        .filter((m) => selected.has(memberKey(m)))
        .map(({ kind, id }) => ({ kind, id }));
      const value = await storiesApi.infographic(ctx, lineKey, picked, approval, controller.signal);
      if (!controller.signal.aborted) {
        setResult(value);
        if (value.image) cacheRef.current.set(signature, value);
        if (confirm) setReason('');
        keepTiming = value.status === 'in_flight';
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(String(e instanceof Error ? e.message : e));
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false);
        if (!keepTiming) setStartedAt(null);
      }
    }
  };

  const generateSvgFallback = async (confirm = false) => {
    setBusy(true);
    setError(null);
    setStartedAt(Date.now());
    setElapsed(0);
    try {
      const res = await knowledgeApi.generateStorylineInfographic(lineKey, {
        humanConfirmed: confirm,
        confirmationReason: confirm ? reason.trim() || '故事线信息图人工二次确认' : undefined,
      });
      if (res.blocked === true) {
        setResult({
          status: 'blocked',
          destination: 'local-svg-card',
          gate: { auditId: 'local', secretItemIds: res.secretItemIds, reason: res.message },
        });
      } else {
        setFallbackSvg(res.svg);
      }
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
      setStartedAt(null);
    }
  };

  const modelImageUrl = result?.image ? `data:${result.image.mimeType};base64,${result.image.data}` : null;
  const imageUrl = modelImageUrl ?? (fallbackSvg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(fallbackSvg)}` : null);
  const inFlight = result?.status === 'in_flight';
  const blocked = result?.status === 'blocked';
  const failed = result?.status === 'failed';
  const atLimit = selected.size >= MAX_INFOGRAPHIC_MEMBERS;

  const download = () => {
    if (!imageUrl) return;
    const a = document.createElement('a');
    a.href = imageUrl;
    // 扩展名跟 MIME 走：本地兜底是 SVG，不能存成 .png
    const mime = result?.image?.mimeType ?? (fallbackSvg ? 'image/svg+xml' : 'image/png');
    const ext = mime.includes('svg') ? 'svg' : mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : 'png';
    a.download = `${label || 'storyline'}-信息图.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  // 按来源类型分组，便于整组勾选
  const groups = useMemo(() => {
    const map = new Map<PivotSource, typeof members>();
    for (const m of members) {
      const list = map.get(m.kind) ?? [];
      list.push(m);
      map.set(m.kind, list);
    }
    return Array.from(map.entries());
  }, [members]);

  return (
    <section style={{ ...panelBox, marginBottom: 16 }} aria-label="生成信息图">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 15 }}>
          生成信息图 · 已选 {selected.size} / 最多 {MAX_INFOGRAPHIC_MEMBERS} 条
        </strong>
        <button
          type="button"
          onClick={onClose}
          style={{
            fontSize: 12,
            padding: '4px 10px',
            border: '1px solid var(--kb-line)',
            background: 'var(--kb-surface-2)',
            color: 'var(--kb-ink-2)',
            cursor: 'pointer',
          }}
        >
          收起面板
        </button>
      </div>

      <div
        style={{
          maxHeight: 240,
          overflowY: 'auto',
          padding: 10,
          borderRadius: 8,
          border: '1px solid var(--kb-line-soft)',
          background: 'var(--kb-surface-2)',
          marginBottom: 12,
        }}
      >
        {groups.map(([kind, list]) => {
          const keys = list.map(memberKey);
          const onCount = keys.filter((k) => selected.has(k)).length;
          const allOn = onCount === keys.length && keys.length > 0;
          return (
            <div key={kind} style={{ marginBottom: 10 }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--kb-ink-2)',
                  marginBottom: 6,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={allOn}
                  disabled={busy || (!allOn && atLimit)}
                  onChange={() => toggleGroup(kind)}
                />
                {sourceLabels[kind]}（{onCount}/{keys.length}）
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(240px, 100%), 1fr))', gap: 6, paddingLeft: 20 }}>
                {list.map((m) => {
                  const k = memberKey(m);
                  const checked = selected.has(k);
                  return (
                    <label
                      key={k}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12.5,
                        cursor: 'pointer',
                        color: 'var(--kb-ink)',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy || (!checked && atLimit)}
                        onChange={() => toggle(k)}
                      />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {cleanDisplayTitle(m.title, m.id)}
                      </span>
                      {m.at && (
                        <span style={{ fontSize: 11, color: 'var(--kb-ink-3, #6b7280)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                          {m.at.slice(0, 10)}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <button
          type="button"
          disabled={busy || selected.size === 0}
          onClick={() => void generateModelImage(false)}
          style={{
            padding: '6px 12px',
            fontSize: 12.5,
            fontWeight: 600,
            border: '1px solid var(--kb-accent)',
            background: 'var(--kb-accent-soft)',
            color: 'var(--kb-accent)',
            cursor: busy || selected.size === 0 ? 'default' : 'pointer',
            opacity: busy || selected.size === 0 ? 0.5 : 1,
          }}
        >
          {busy ? '生成中…' : '生成信息图'}
        </button>
        {imageUrl && (
          <button
            type="button"
            onClick={download}
            style={{
              padding: '6px 12px',
              fontSize: 12.5,
              border: '1px solid var(--kb-line)',
              background: 'var(--kb-surface)',
              color: 'var(--kb-ink-2)',
              cursor: 'pointer',
            }}
          >
            下载
          </button>
        )}
        {imageUrl && (
          <button
            type="button"
            title="忽略缓存，重新出图"
            onClick={() => {
              const sig = members
                .filter((m) => selected.has(memberKey(m)))
                .map(memberKey)
                .sort()
                .join('|');
              cacheRef.current.delete(sig);
              void generateModelImage(false);
            }}
            style={{
              padding: '6px 12px',
              fontSize: 12.5,
              border: '1px solid var(--kb-line)',
              background: 'var(--kb-surface)',
              color: 'var(--kb-ink-2)',
              cursor: 'pointer',
            }}
          >
            重新生成
          </button>
        )}
        <span style={{ fontSize: 12, color: 'var(--kb-ink-3)' }}>
          {selected.size === 0
            ? '请至少勾选一条证据'
            : atLimit
              ? `已达 ${MAX_INFOGRAPHIC_MEMBERS} 条上限，取消勾选后可换选`
              : '可按来源类型整组勾选'}
        </span>
      </div>

      {(busy || inFlight) && (
        <div
          role="status"
          style={{ fontSize: 12.5, color: 'var(--kb-ink-2)', marginBottom: 8, fontVariantNumeric: 'tabular-nums' }}
        >
          生成中 · 已等待 {elapsed} 秒
        </div>
      )}

      {error && (
        <div role="alert" style={{ fontSize: 12.5, color: 'var(--kb-rose)', marginBottom: 8 }}>
          {error}
          <button
            type="button"
            onClick={() => void generateModelImage(false)}
            style={{
              marginLeft: 8,
              fontSize: 12,
              padding: '2px 8px',
              border: '1px solid var(--kb-line)',
              background: 'var(--kb-surface)',
              color: 'var(--kb-ink-2)',
              cursor: 'pointer',
            }}
          >
            重试
          </button>
          <button
            type="button"
            onClick={() => void generateSvgFallback(false)}
            style={{
              marginLeft: 8,
              fontSize: 12,
              padding: '2px 8px',
              border: '1px solid var(--kb-line)',
              background: 'var(--kb-surface)',
              color: 'var(--kb-ink-2)',
              cursor: 'pointer',
            }}
          >
            改用本地出图
          </button>
        </div>
      )}

      {!busy && !inFlight && result && !blocked && !failed && !result.image && (
        <div style={{ fontSize: 12.5, color: 'var(--kb-ink-2)', marginBottom: 8 }}>
          {INFOGRAPHIC_STATUS_TEXT[result.status] ?? result.status}
        </div>
      )}

      {failed && (
        <div role="alert" style={{ fontSize: 12.5, color: 'var(--kb-rose)', marginBottom: 8 }}>
          生成失败{result?.error ? `：${result.error}` : ''}
          <button
            type="button"
            onClick={() => void generateModelImage(false)}
            style={{
              marginLeft: 8,
              fontSize: 12,
              padding: '2px 8px',
              border: '1px solid var(--kb-line)',
              background: 'var(--kb-surface)',
              color: 'var(--kb-ink-2)',
              cursor: 'pointer',
            }}
          >
            重试
          </button>
          <button
            type="button"
            onClick={() => void generateSvgFallback(false)}
            style={{
              marginLeft: 8,
              fontSize: 12,
              padding: '2px 8px',
              border: '1px solid var(--kb-line)',
              background: 'var(--kb-surface)',
              color: 'var(--kb-ink-2)',
              cursor: 'pointer',
            }}
          >
            改用本地出图
          </button>
        </div>
      )}

      {blocked && result?.gate && (
        <div
          role="alert"
          style={{
            padding: 12,
            borderRadius: 8,
            border: '1px solid var(--kb-rose)',
            background: 'var(--kb-rose-soft)',
            marginBottom: 10,
            fontSize: 12.5,
          }}
        >
          <strong style={{ color: 'var(--kb-rose)' }}>
            包含商密材料，需确认后发送至外部出图服务（涉及 {result.gate.secretItemIds.length} 项）
          </strong>
          <div style={{ fontSize: 12, color: 'var(--kb-ink-2)', marginTop: 4 }}>
            命中材料：{result.gate.secretItemIds.join('、')}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <input
              aria-label="放行理由"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="填写放行理由"
              style={{ flex: '1 1 240px', fontSize: 12, padding: '5px 8px' }}
            />
            <button
              type="button"
              disabled={busy || !reason.trim()}
              onClick={() =>
                void (result.gate?.auditId === 'local' ? generateSvgFallback(true) : generateModelImage(true))
              }
              style={{
                fontSize: 12,
                padding: '5px 12px',
                border: '1px solid var(--kb-accent)',
                background: 'var(--kb-accent-soft)',
                color: 'var(--kb-accent)',
                cursor: busy || !reason.trim() ? 'not-allowed' : 'pointer',
                opacity: busy || !reason.trim() ? 0.5 : 1,
              }}
            >
              确认并生成
            </button>
          </div>
        </div>
      )}

      {imageUrl && (
        <figure style={{ margin: 0 }}>
          <button
            type="button"
            onClick={() => setZoomed((v) => !v)}
            aria-label={zoomed ? '缩小预览' : '放大预览'}
            style={{ display: 'block', padding: 0, border: 'none', background: 'transparent', cursor: 'zoom-in', maxWidth: '100%' }}
          >
            <img
              alt={`${label} 信息图`}
              src={imageUrl}
              style={{
                maxWidth: '100%',
                width: zoomed ? '100%' : '60%',
                height: 'auto',
                borderRadius: 8,
                border: '1px solid var(--kb-line)',
              }}
            />
          </button>
          <figcaption style={{ fontSize: 12, color: 'var(--kb-ink-3)', marginTop: 6 }}>
            {result?.status === 'cached' ? '已生成（缓存）' : '已生成'} · 点击图片可放大
          </figcaption>
        </figure>
      )}
    </section>
  );
}
