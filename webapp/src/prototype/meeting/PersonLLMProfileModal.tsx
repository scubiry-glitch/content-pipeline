// PersonLLMProfileModal — AxisPeople · manage tab "AI 画像" 按钮的浮层
//
// 调 POST /people/:id/llm-profile 把该人物的全部历史轨迹（承诺/角色/发言/沉默/偏差
// + 原文片段）丢给 LLM，生成 markdown 画像。结果可选 persist 到 mn_people.metadata。

import { useEffect, useRef, useState } from 'react';
import { meetingNotesApi, type ProfileSourcesCatalog } from '../../api/meetingNotes';
import { EXPERT_DOMAINS } from '../../config/expertDomains';
import { Icon } from './_atoms';
import { PersonLLMProfileContent } from './PersonLLMProfileContent';
import {
  buildDefaultFieldChoices,
  ExpertProfileDiffReview,
  type ExpertFieldChoices,
  type ExpertProfileSnapshot,
} from './ExpertProfileDiffReview';
import { ProfileSourcesPicker } from './ProfileSourcesPicker';

type Sources = {
  meetings: number;
  commitments: number;
  roleTrajectory: number;
  speechRows: number;
  silenceRows: number;
  biases: number;
  segments: number;
  documents?: number;
  scopeId: string | null;
};

type Result = {
  content: string;
  model: string | null;
  generatedAt: string | null;
  sources: Sources | null;
  promptChars: number | null;
  usage: { inputTokens?: number; outputTokens?: number } | null;
  /** true=来自 mn_people.metadata 缓存，false=本次现场生成 */
  fromCache: boolean;
  /** 自 generatedAt 之后又参与了多少场新会议（仅 fromCache=true 有效） */
  meetingsSinceCache?: number | null;
};

/** mn_people.metadata.expert_export —— 上次把该人物导入专家库时留下的痕迹 */
export type PersonExpertExport = {
  expert_id: string;
  domainCode: string;
  level: 'senior' | 'domain';
  exportedAt?: string;
  wasOverwrite?: boolean;
};

/**
 * 后端 import-as-expert 只认 S / E01–E12（见 router.ts 的 DOMAIN_NAMES）。
 * expertDomains.ts 里的其它 code（如 E13）选了必然 400，这里过滤掉。
 */
const IMPORTABLE_DOMAINS = EXPERT_DOMAINS.filter((d) => d.code === 'S' || /^E(0[1-9]|1[0-2])$/.test(d.code));

/** 从上次的 expert_id（形如 `S-<slug>` / `E07-<slug>`）里取回 slug，保证"更新"写回同一条而不是新开一条 */
function slugFromExpertId(expertId: string | undefined): string | undefined {
  const m = /^(?:S|E\d{2})-(.+)$/.exec(expertId ?? '');
  return m ? m[1] : undefined;
}

export function PersonLLMProfileModal({
  personId,
  expertId,
  personName,
  scopeId,
  expertExport,
  expectedWorkspace,
  onSwitchWorkspace,
  freshOnOpen,
  selectSourcesFirst,
  onExported,
  onClose,
}: {
  personId?: string;
  /** 从专家管理页打开时传 expertId，直接结合关联会议纪要 + 专家知识材料 + 知识库文档更新该专家 */
  expertId?: string;
  personName: string;
  scopeId?: string;
  /** 上次导入专家库的记录；有则默认"更新同一条"，无则默认新建 */
  expertExport?: PersonExpertExport | null;
  /** 页面加载该人物时所在的工作区（用于多标签页切换工作区后给出明确提示并一键切回） */
  expectedWorkspace?: { id: string; name: string } | null;
  onSwitchWorkspace?: (workspaceId: string) => Promise<void>;
  /**
   * true = 打开立即重新抽取 + 生成（不读缓存、不等待选原料）。
   */
  freshOnOpen?: boolean;
  /**
   * true = 打开时先展开「抽取原料清单」，让用户勾选会议纪要和文档后再手动点「开始生成画像」。
   * 新建 / 更新专家档案入口使用此模式。
   */
  selectSourcesFirst?: boolean;
  onExported?: (info: PersonExpertExport) => void;
  onClose: () => void;
}) {
  const isExpertMode = Boolean(expertId);
  const [state, setState] = useState<'idle' | 'loading' | 'ok' | 'err'>(() => (selectSourcesFirst ? 'idle' : 'loading'));
  const [pickerOpen, setPickerOpen] = useState<boolean>(() => Boolean(selectSourcesFirst));
  const [result, setResult] = useState<Result | null>(null);
  const [streamMeta, setStreamMeta] = useState<{ sources: Sources; promptChars: number } | null>(null);
  const [streamFallback, setStreamFallback] = useState<{ label: string; model: string; reason: string } | null>(null);
  const [streamText, setStreamText] = useState('');
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [errStatus, setErrStatus] = useState<number | null>(null);
  const [switchingWs, setSwitchingWs] = useState(false);
  const [persisting, setPersisting] = useState(false);
  const [persisted, setPersisted] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // 原料清单：会议纪要 + 专家知识材料 + 知识库文档
  const [sourcesCatalog, setSourcesCatalog] = useState<ProfileSourcesCatalog | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [selectedMeetingIds, setSelectedMeetingIds] = useState<string[]>([]);
  const [selectedKnowledgeIds, setSelectedKnowledgeIds] = useState<string[]>([]);
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [sourcesTouched, setSourcesTouched] = useState(false);

  // 写入专家库相关：domain + level 用户手选，提升准确率。
  // 有上次导出记录时回填，否则默认 S / senior。
  const [exportDomainCode, setExportDomainCode] = useState<string>(() =>
    expertExport && IMPORTABLE_DOMAINS.some((d) => d.code === expertExport.domainCode) ? expertExport.domainCode : 'S',
  );
  const [exportLevel, setExportLevel] = useState<'senior' | 'domain'>(() =>
    expertExport?.level === 'domain' || expertExport?.level === 'senior' ? expertExport.level : 'senior',
  );
  // LLM 每次生成的 JSON expert_id 可能不一样；锁定为上次的 slug，更新才落到同一条
  const lockedSlug = slugFromExpertId(expertExport?.expert_id);
  // phase: idle = 未开始 / previewing = 正在 dry-run / preview = preview 已就绪等用户确认 / confirming = 正在真写 / done = 写入完成
  type ExportPhase = 'idle' | 'previewing' | 'preview' | 'confirming' | 'done';
  const [exportPhase, setExportPhase] = useState<ExportPhase>('idle');
  const [exportPreview, setExportPreview] = useState<{
    willOverwrite: boolean;
    crossWorkspace: boolean;
    workspaceName: string | null;
    existing: (ExpertProfileSnapshot & { updated_at: string; workspace_name: string | null }) | null;
    preview: ExpertProfileSnapshot;
    domainName: string;
  } | null>(null);
  const [fieldChoices, setFieldChoices] = useState<ExpertFieldChoices | null>(null);
  const [exported, setExported] = useState<{ expert_id: string; domainName: string; level: string; wasOverwrite: boolean; workspaceName: string | null } | null>(null);
  const [exportErr, setExportErr] = useState<string | null>(null);

  async function loadSourcesCatalog(q?: string) {
    setSourcesLoading(true);
    try {
      const fetcher = isExpertMode
        ? meetingNotesApi.getExpertProfileSources
        : meetingNotesApi.getPersonProfileSources;
      const target = isExpertMode ? expertId : personId;
      if (typeof fetcher !== 'function' || !target) return;
      const data = await fetcher(target, q);
      setSourcesCatalog(data);
      if (!q && !sourcesTouched) {
        setSelectedMeetingIds(data.meetings.slice(0, 10).map((m) => m.id));
        setSelectedKnowledgeIds(data.knowledgeSources.map((k) => k.id));
        if (data.domainCode && IMPORTABLE_DOMAINS.some((d) => d.code === data.domainCode)) {
          setExportDomainCode(data.domainCode);
        }
        if (data.level === 'senior' || data.level === 'domain') {
          setExportLevel(data.level);
        }
      }
    } catch { /* 清单拉取失败不阻塞主流程 */ } finally {
      setSourcesLoading(false);
    }
  }

  function toggleId(list: string[], id: string, setter: (next: string[]) => void) {
    setSourcesTouched(true);
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }

  function formatNotFoundMsg() {
    if (expectedWorkspace?.name) {
      return `当前工作区找不到该人物（可能已在其他标签页切换了工作区；此页打开时位于「${expectedWorkspace.name}」）。`;
    }
    return '当前工作区找不到该人物（可能已在其他标签页切换了工作区，或该人物已被合并/删除），请切换回对应工作区并刷新页面后重试。';
  }

  function exportErrMsg(e: any) {
    const code = (e as { code?: string }).code;
    const status = (e as { status?: number }).status;
    return status === 404 ? formatNotFoundMsg()
      : code === 'NO_PROFILE' ? '请先点"保存到人物 metadata"再导入。'
      : code === 'NO_JSON_BLOCK' ? '画像里没有结构化 JSON 区块，请点"重新生成"再试。'
      : code === 'JSON_PARSE_FAIL' ? `LLM 生成的 JSON 不合法：${e?.message ?? ''}`
      : e?.message ?? String(e);
  }

  async function previewExport() {
    setExportPhase('previewing');
    setExportErr(null);
    try {
      const r = isExpertMode && expertId
        ? await meetingNotesApi.applyExpertProfile(expertId, {
            profileContent: result?.content ?? '',
            domainCode: exportDomainCode,
            level: exportLevel,
            dryRun: true,
          })
        : await meetingNotesApi.importPersonAsExpert(personId || '', {
            domainCode: exportDomainCode,
            level: exportLevel,
            expertIdSlug: lockedSlug,
            profileContent: result?.content,
            dryRun: true,
          });
      if (r.dryRun === false) {
        setExported({ expert_id: r.expert_id, domainName: r.domainName, level: r.level, wasOverwrite: r.wasOverwrite, workspaceName: r.workspaceName });
        setExportPhase('done');
        return;
      }
      setExportPreview({
        willOverwrite: r.willOverwrite,
        crossWorkspace: r.crossWorkspace,
        workspaceName: r.workspaceName,
        existing: r.existing,
        preview: r.preview,
        domainName: r.domainName,
      });
      setFieldChoices(r.willOverwrite && r.existing ? buildDefaultFieldChoices(r.existing, r.preview) : null);
      setExportPhase('preview');
    } catch (e: any) {
      setExportErr(exportErrMsg(e));
      setExportPhase('idle');
    }
  }

  async function confirmExport() {
    setExportPhase('confirming');
    setExportErr(null);
    try {
      const r = isExpertMode && expertId
        ? await meetingNotesApi.applyExpertProfile(expertId, {
            profileContent: result?.content ?? '',
            domainCode: exportDomainCode,
            level: exportLevel,
            fieldChoices: fieldChoices ?? undefined,
          })
        : await meetingNotesApi.importPersonAsExpert(personId || '', {
            domainCode: exportDomainCode,
            level: exportLevel,
            expertIdSlug: lockedSlug,
            profileContent: result?.content,
            fieldChoices: fieldChoices ?? undefined,
          });
      if (r.dryRun === true) return;
      setExported({ expert_id: r.expert_id, domainName: r.domainName, level: r.level, wasOverwrite: r.wasOverwrite, workspaceName: r.workspaceName });
      setExportPhase('done');
      onExported?.({
        expert_id: r.expert_id,
        domainCode: r.domainCode,
        level: r.level,
        exportedAt: new Date().toISOString(),
        wasOverwrite: r.wasOverwrite,
      });
    } catch (e: any) {
      setExportErr(exportErrMsg(e));
      setExportPhase('preview');
    }
  }

  function cancelExportPreview() {
    setExportPreview(null);
    setFieldChoices(null);
    setExportPhase('idle');
  }

  async function generate(persist: boolean, useExplicitSources = false) {
    // 已有审阅好的画像时，点击"保存"直接 PUT 落库，不重复调 LLM
    if (persist && !isExpertMode && personId && result?.content && typeof meetingNotesApi.savePersonLLMProfile === 'function') {
      setPersisting(true);
      try {
        const saved = await meetingNotesApi.savePersonLLMProfile(personId, {
          content: result.content,
          model: result.model,
          generatedAt: result.generatedAt,
          sources: result.sources,
        });
        setResult((prev) => (prev ? { ...prev, generatedAt: saved.generatedAt } : prev));
        setPersisted(true);
      } catch (e: any) {
        const status = (e as { status?: number }).status ?? null;
        setErrStatus(status);
        setErrMsg(status === 404 ? formatNotFoundMsg() : (e?.message ?? String(e)));
        setState('err');
      } finally {
        setPersisting(false);
      }
      return;
    }

    abortRef.current?.abort();
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    abortRef.current = ctrl;

    if (persist) setPersisting(true);
    else {
      setPickerOpen(false);
      setState('loading');
      setErrMsg(null);
      setErrStatus(null);
      setPersisted(false);
      setExportPhase('idle');
      setExportPreview(null);
      setFieldChoices(null);
      setStreamMeta(null);
      setStreamFallback(null);
      setStreamText('');
    }
    const extraSources = useExplicitSources || sourcesTouched
      ? {
          meetingIds: selectedMeetingIds,
          knowledgeSourceIds: selectedKnowledgeIds,
          assetIds: selectedAssetIds,
        }
      : {
          assetIds: selectedAssetIds.length ? selectedAssetIds : undefined,
        };
    try {
      const cbs = {
        onMeta: (m: { sources: Sources; promptChars: number }) => setStreamMeta(m),
        onFallback: (fb: { label: string; model: string; reason: string }) =>
          setStreamFallback({ label: fb.label, model: fb.model, reason: fb.reason }),
        onDelta: (delta: string) => setStreamText((prev) => prev + delta),
      };
      const r = isExpertMode && expertId
        ? await meetingNotesApi.streamExpertLLMProfile(expertId, { persist, ...extraSources }, cbs, ctrl?.signal)
        : typeof meetingNotesApi.streamPersonLLMProfile === 'function'
        ? await meetingNotesApi.streamPersonLLMProfile(
            personId || '',
            { scopeId, persist, expertId: expertExport?.expert_id, ...extraSources },
            cbs,
            ctrl?.signal,
          )
        : await meetingNotesApi.generatePersonLLMProfile(personId || '', { scopeId, persist });
      setResult({ ...r, fromCache: false });
      setState('ok');
      if (persist) setPersisted(true);
    } catch (e: any) {
      if (e?.name === 'AbortError') return;
      const code = (e as { code?: string }).code;
      const status = (e as { status?: number }).status ?? null;
      const msg = status === 404
        ? formatNotFoundMsg()
        : code === 'NO_HISTORY'
        ? '暂无关联会议轨迹或知识文档，可在上方展开「抽取原料清单」勾选知识库文档后重新生成。'
        : code === 'LLM_UNAVAILABLE'
        ? `LLM 不可达：${e.message ?? ''}`
        : e?.message ?? String(e);
      setErrStatus(status);
      setErrMsg(msg);
      setState('err');
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setPersisting(false);
    }
  }

  async function switchBackAndRetry() {
    if (!expectedWorkspace || !onSwitchWorkspace) return;
    setSwitchingWs(true);
    try {
      await onSwitchWorkspace(expectedWorkspace.id);
      await generate(false);
    } catch (e: any) {
      setErrMsg(`切回工作区「${expectedWorkspace.name}」失败：${e?.message ?? String(e)}`);
      setState('err');
    } finally {
      setSwitchingWs(false);
    }
  }

  // React 18 StrictMode 在 dev 下会 mount → unmount → mount 双跑 effect。
  // 上一版只用 cancelled 标志能跳过重复 setState，但 fetch 已经发出去，
  // 后端会真的跑两遍 LLM（10-30 秒 + 双倍 token）。
  // 这里用 ref 锁住 (personId|scopeId) 这个键：同一个键的第二次 effect 直接 return。
  const inflightKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const key = `${personId ?? ''}|${expertId ?? ''}|${scopeId ?? ''}|${selectSourcesFirst ? 'pick' : freshOnOpen ? 'fresh' : 'cache'}`;
    if (inflightKeyRef.current === key) return;
    inflightKeyRef.current = key;

    void loadSourcesCatalog();

    let cancelled = false;
    (async () => {
      if (selectSourcesFirst) {
        setState('idle');
        setPickerOpen(true);
        setErrMsg(null);
        return;
      }
      setState('loading');
      setErrMsg(null);
      if (freshOnOpen || isExpertMode) {
        if (!cancelled) generate(false);
        return;
      }
      try {
        const cached = await meetingNotesApi.getPersonLLMProfile(personId || '');
        if (cancelled) return;
        if (cached.cached) {
          setResult({
            content: cached.content,
            model: cached.model,
            generatedAt: cached.generatedAt,
            sources: cached.sources,
            promptChars: null,
            usage: null,
            fromCache: true,
            meetingsSinceCache: cached.meetingsSinceCache,
          });
          setState('ok');
          setPersisted(true);
          return;
        }
      } catch {
        // GET 缓存失败不阻塞主流程
      }
      if (!cancelled) {
        setState('idle');
        setPickerOpen(true);
      }
    })();
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personId, expertId, scopeId]);

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{
        ['--ink' as string]: 'var(--ui-ink, #1A1410)',
        ['--ink-2' as string]: 'var(--ui-ink-2, #4A433B)',
        ['--ink-3' as string]: 'var(--ui-ink-3, #7A7267)',
        ['--paper' as string]: 'var(--ui-paper, #FAF8F4)',
        ['--paper-2' as string]: 'var(--ui-muted, #F2EEE6)',
        ['--paper-3' as string]: 'var(--ui-line-soft, #EAE4D9)',
        ['--line' as string]: 'var(--ui-line, #DDD5C7)',
        ['--line-2' as string]: 'var(--ui-line-soft, #EAE4D9)',
        ['--sans' as string]: 'var(--ui-sans, system-ui, -apple-system, sans-serif)',
        ['--serif' as string]: 'var(--ui-serif, Georgia, serif)',
        ['--mono' as string]: 'var(--ui-mono, ui-monospace, SFMono-Regular, monospace)',
        position: 'fixed', inset: 0, zIndex: 1200,
        background: 'rgba(30, 28, 26, 0.5)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: 'var(--sans)',
        color: 'var(--ink)',
      }}
    >
      <div style={{
        width: 'min(780px, 94vw)', maxHeight: '88vh',
        background: 'var(--paper)', border: '1px solid var(--line)', borderRadius: 8,
        boxShadow: '0 28px 64px -10px rgba(0,0,0,0.3)',
        display: 'flex', flexDirection: 'column', position: 'relative',
      }}>
        <button onClick={onClose} title="关闭" style={{
          position: 'absolute', top: 12, right: 14,
          border: '1px solid var(--line)', background: 'var(--paper)', borderRadius: 4,
          width: 26, height: 26, cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--ink-2)',
        }}>
          <Icon name="x" size={12} />
        </button>

        <div style={{ padding: '20px 24px 12px' }}>
          <div style={{
            fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-3)',
            textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 4,
          }}>AI 人物画像 · LLM Profile</div>
          <h2 style={{
            fontFamily: 'var(--serif)', fontSize: 22, fontWeight: 600, margin: 0,
            letterSpacing: '-0.005em',
          }}>{personName}</h2>
          <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 6, lineHeight: 1.5 }}>
            综合该专家/人物关联的会议纪要、历史轨迹与知识文档，流式生成结构化画像；更新已有专家时支持逐项对比保留。
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '8px 24px 16px' }}>
          <ProfileSourcesPicker
            catalog={sourcesCatalog}
            loading={sourcesLoading}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            selectedMeetingIds={selectedMeetingIds}
            selectedKnowledgeIds={selectedKnowledgeIds}
            selectedAssetIds={selectedAssetIds}
            onToggleMeeting={(id) => toggleId(selectedMeetingIds, id, setSelectedMeetingIds)}
            onSelectAllMeetings={() => {
              if (!sourcesCatalog) return;
              setSourcesTouched(true);
              setSelectedMeetingIds(sourcesCatalog.meetings.map((m) => m.id));
            }}
            onClearMeetings={() => {
              setSourcesTouched(true);
              setSelectedMeetingIds([]);
            }}
            onToggleKnowledge={(id) => toggleId(selectedKnowledgeIds, id, setSelectedKnowledgeIds)}
            onToggleAsset={(id) => toggleId(selectedAssetIds, id, setSelectedAssetIds)}
            onSearchDocs={(q) => { void loadSourcesCatalog(q); }}
            onRegenerate={() => { void generate(false, true); }}
            actionMode={state === 'idle' && !result ? 'start' : 'regenerate'}
            busy={state === 'loading'}
          />
          {state === 'idle' && !pickerOpen && (
            <div style={{
              padding: '16px', borderRadius: 6,
              background: 'var(--paper-2)', border: '1px dashed var(--line)',
              fontSize: 12.5, color: 'var(--ink-2)', lineHeight: 1.6,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap',
            }}>
              <span>请先在上方展开「抽取原料清单」确认要纳入的会议纪要与文档，或直接开始生成。</span>
              <button
                type="button"
                disabled={sourcesLoading || (selectedMeetingIds.length === 0 && selectedKnowledgeIds.length === 0 && selectedAssetIds.length === 0)}
                onClick={() => { void generate(false, true); }}
                style={{
                  padding: '7px 14px', borderRadius: 4, fontSize: 12.5, fontWeight: 500,
                  border: '1px solid #1A1410', background: '#1A1410', color: '#F0E8D6',
                  cursor: sourcesLoading ? 'not-allowed' : 'pointer',
                }}
              >{sourcesLoading ? '加载清单中…' : '开始生成画像'}</button>
            </div>
          )}
          {state === 'loading' && (
            <div style={{ padding: streamText ? '8px 0' : 24 }}>
              <div style={{
                marginBottom: streamText ? 12 : 0,
                padding: '8px 12px', borderRadius: 4,
                background: 'var(--paper-2)', color: 'var(--ink-3)',
                fontSize: 12.5, lineHeight: 1.5,
              }}>
                {streamMeta
                  ? `已汇集 ${streamMeta.sources.meetings} 场会议${streamMeta.sources.documents ? ` · ${streamMeta.sources.documents} 篇文档` : ''} · ${streamMeta.sources.segments} 段原文（${streamMeta.promptChars} 字），${streamFallback ? `主通道${streamFallback.reason}，已切备用 ${streamFallback.label}（${streamFallback.model}）` : ''}流式生成中…${streamText ? `（已输出 ${streamText.length} 字）` : ''}`
                  : '正在汇集会议纪要与知识文档，连接 LLM 流式生成…'}
              </div>
              {streamText && (
                <PersonLLMProfileContent
                  content={streamText}
                  personName={personName}
                  streaming
                />
              )}
            </div>
          )}
          {state === 'err' && (
            <div style={{
              padding: '14px 16px', borderRadius: 5,
              background: '#fef2f2', color: '#991b1b', border: '1px solid #fecaca',
              fontSize: 12.5, lineHeight: 1.5,
            }}>
              {errMsg}
              <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {errStatus === 404 && expectedWorkspace && onSwitchWorkspace && (
                  <button onClick={switchBackAndRetry} disabled={switchingWs} style={{
                    padding: '6px 12px', border: '1px solid #991b1b', background: '#991b1b',
                    color: '#fff', borderRadius: 4, fontSize: 12, cursor: switchingWs ? 'wait' : 'pointer',
                  }}>{switchingWs ? '切换中…' : `切回「${expectedWorkspace.name}」并重试`}</button>
                )}
                <button onClick={() => generate(false)} disabled={switchingWs} style={{
                  padding: '6px 12px', border: '1px solid #fecaca', background: '#fff',
                  color: '#991b1b', borderRadius: 4, fontSize: 12, cursor: 'pointer',
                }}>重试</button>
              </div>
            </div>
          )}
          {state === 'ok' && result && (
            <>
              {result.fromCache && result.generatedAt && (
                <div style={{
                  marginBottom: 8, padding: '6px 10px',
                  background: '#fef9c3', border: '1px solid #fde68a', borderRadius: 4,
                  fontSize: 11.5, color: '#854d0e',
                  display: 'flex', alignItems: 'center', gap: 8,
                }}>
                  <span>📌 上次保存于 {new Date(result.generatedAt).toLocaleString('zh-CN')}（缓存版，未消耗 token）</span>
                </div>
              )}
              {result.fromCache && (result.meetingsSinceCache ?? 0) > 0 && (
                <div style={{
                  marginBottom: 8, padding: '6px 10px',
                  background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 4,
                  fontSize: 11.5, color: '#991b1b',
                  display: 'flex', alignItems: 'center', gap: 8,
                }}>
                  <span>⚠️ 上次保存后该人物又参与了 {result.meetingsSinceCache} 场新会议未纳入画像，建议点"重新生成"</span>
                </div>
              )}
              <div style={{
                marginBottom: 12, padding: '8px 12px',
                background: 'var(--paper-2)', borderRadius: 4,
                fontFamily: 'var(--mono)', fontSize: 10.5, color: 'var(--ink-3)',
                display: 'flex', flexWrap: 'wrap', gap: 14,
              }}>
                {result.model && <span>model: {result.model}</span>}
                {result.promptChars != null && <span>prompt: {result.promptChars} 字</span>}
                {result.sources && (
                  <>
                    <span>会议: {result.sources.meetings}</span>
                    {result.sources.documents ? <span>文档: {result.sources.documents}</span> : null}
                    <span>承诺: {result.sources.commitments}</span>
                    <span>角色: {result.sources.roleTrajectory}</span>
                    <span>发言: {result.sources.speechRows}</span>
                    <span>原文段: {result.sources.segments}</span>
                  </>
                )}
                {result.usage && (
                  <span>tokens: {result.usage.inputTokens ?? '?'}↓/{result.usage.outputTokens ?? '?'}↑</span>
                )}
              </div>
              <PersonLLMProfileContent
                content={result.content}
                personName={personName}
              />

              {/* 写入专家库面板：必须先持久化画像才能导入 */}
              <div style={{
                marginTop: 18, padding: '14px 14px',
                border: '1px solid var(--line)', borderRadius: 6,
                background: 'var(--paper-2)',
              }}>
                <div style={{
                  fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-3)',
                  textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 8,
                }}>导入到专家库</div>
                {exportPhase === 'done' && exported ? (
                  <div style={{
                    padding: '10px 12px', borderRadius: 4,
                    background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0',
                    fontSize: 12.5, lineHeight: 1.6,
                  }}>
                    ✓ {exported.wasOverwrite ? '已覆盖更新' : '已新建'}专家库条目：<code style={{ fontFamily: 'var(--mono)' }}>{exported.expert_id}</code>
                    （{exported.domainName} · {exported.level === 'senior' ? '特级专家' : '领域专家'}）
                    {exported.workspaceName && ` · 工作区「${exported.workspaceName}」`}
                    <div style={{ marginTop: 6, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                      <a href={`/expert-admin/${encodeURIComponent(exported.expert_id)}`} style={{
                        color: '#059669', textDecoration: 'underline', fontWeight: 600,
                      }}>进入专家页面 ↗</a>
                      <a href="/expert-library" target="_blank" rel="noreferrer" style={{
                        color: '#059669', textDecoration: 'underline',
                      }}>打开专家库 →</a>
                    </div>
                  </div>
                ) : exportPhase === 'preview' && exportPreview ? (
                  <div>
                    {exportPreview.willOverwrite ? (
                      <div style={{
                        padding: '8px 10px', marginBottom: 10,
                        background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 4,
                        fontSize: 12.5, color: '#854d0e', lineHeight: 1.55,
                      }}>
                        ⚠️ 该 expert_id 已存在，确认后会<b>覆盖</b>已有专家：
                        <div style={{ marginTop: 4, fontFamily: 'var(--mono)', fontSize: 11 }}>
                          existing: {exportPreview.existing?.name} · 上次更新 {exportPreview.existing?.updated_at && new Date(exportPreview.existing.updated_at).toLocaleString('zh-CN')}
                          {exportPreview.existing?.workspace_name && ` · 工作区「${exportPreview.existing.workspace_name}」`}
                        </div>
                        {exportPreview.crossWorkspace && (
                          <div style={{ marginTop: 4, color: '#b91c1c' }}>
                            这条专家在另一个工作区。确认后原地覆盖，它不会搬到当前工作区。
                          </div>
                        )}
                      </div>
                    ) : (
                      <div style={{
                        padding: '8px 10px', marginBottom: 10,
                        background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: 4,
                        fontSize: 12.5, color: '#065f46',
                      }}>
                        ✓ 将在{exportPreview.workspaceName ? `工作区「${exportPreview.workspaceName}」` : '当前工作区'}<b>新建</b>专家
                      </div>
                    )}
                    {exportPreview.willOverwrite && exportPreview.existing && fieldChoices ? (
                      <ExpertProfileDiffReview
                        existing={exportPreview.existing}
                        incoming={exportPreview.preview}
                        choices={fieldChoices}
                        onChange={setFieldChoices}
                      />
                    ) : (
                      <div style={{
                        padding: '10px 12px', marginBottom: 10,
                        background: 'var(--paper)', border: '1px solid var(--line)', borderRadius: 4,
                        fontSize: 12, lineHeight: 1.7, color: 'var(--ink-2)',
                      }}>
                        <div><b>expert_id:</b> <code style={{ fontFamily: 'var(--mono)' }}>{exportPreview.preview.expert_id}</code></div>
                        <div><b>name:</b> {exportPreview.preview.name}</div>
                        <div><b>domain:</b> {exportPreview.preview.domain.join(', ')}</div>
                        <div><b>title:</b> {exportPreview.preview.display_metadata?.profile?.title ?? '—'}</div>
                        <div><b>signature_phrases:</b> {(exportPreview.preview.signature_phrases || []).slice(0, 3).join(' / ') || '—'}{exportPreview.preview.signature_phrases.length > 3 ? ` +${exportPreview.preview.signature_phrases.length - 3}` : ''}</div>
                        <div><b>anti_patterns:</b> {(exportPreview.preview.anti_patterns || []).slice(0, 3).join(' / ') || '—'}</div>
                        <div style={{
                          marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--line-2)',
                          display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: 11.5, color: 'var(--ink-3)',
                        }}>
                          <span title="cognition.mentalModels">
                            🧠 mental models: <b style={{ color: (exportPreview.preview.persona?.cognition?.mentalModels?.length ?? 0) > 0 ? 'var(--ink)' : '#b91c1c' }}>{exportPreview.preview.persona?.cognition?.mentalModels?.length ?? 0}</b>
                          </span>
                          <span title="cognition.heuristics">
                            ⚡ heuristics: <b style={{ color: (exportPreview.preview.persona?.cognition?.heuristics?.length ?? 0) > 0 ? 'var(--ink)' : '#b91c1c' }}>{exportPreview.preview.persona?.cognition?.heuristics?.length ?? 0}</b>
                          </span>
                          <span title="emm.veto_rules / critical_factors">
                            🚫 EMM veto/critical: <b style={{ color: (exportPreview.preview.emm?.veto_rules?.length ?? 0) > 0 ? 'var(--ink)' : '#b91c1c' }}>
                              {exportPreview.preview.emm?.veto_rules?.length ?? 0} / {exportPreview.preview.emm?.critical_factors?.length ?? 0}
                            </b>
                          </span>
                          <span title="output_schema.rubrics">
                            📋 rubrics: <b style={{ color: (exportPreview.preview.output_schema?.rubrics?.length ?? 0) > 0 ? 'var(--ink)' : '#b91c1c' }}>{exportPreview.preview.output_schema?.rubrics?.length ?? 0}</b>
                          </span>
                        </div>
                        {(exportPreview.preview.emm?.veto_rules?.length ?? 0) === 0 && (
                          <div style={{ marginTop: 6, fontSize: 11, color: '#b91c1c' }}>
                            ⚠ EMM veto_rules 为空。LLM 没生成或原料不足 — 评审会缺一票否决门禁。点"重新生成"再试可能补回来。
                          </div>
                        )}
                      </div>
                    )}
                    {exportErr && (
                      <div style={{
                        padding: '8px 10px', marginBottom: 10,
                        background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 4,
                        fontSize: 12, color: '#991b1b', lineHeight: 1.5,
                      }}>{exportErr}</div>
                    )}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        onClick={confirmExport}
                        disabled={exportPhase !== 'preview'}
                        style={{
                          padding: '8px 16px', borderRadius: 4, fontSize: 12.5,
                          border: '1px solid #1A1410',
                          background: '#1A1410', color: '#F0E8D6',
                          cursor: 'pointer', fontWeight: 500,
                        }}
                      >{exportPreview.willOverwrite ? '按已选方案应用更新' : '确认新建专家'}</button>
                      <button
                        onClick={cancelExportPreview}
                        style={{
                          padding: '8px 14px', borderRadius: 4, fontSize: 12.5,
                          border: '1px solid var(--line)',
                          background: 'var(--paper)', color: 'var(--ink-2)',
                          cursor: 'pointer',
                        }}
                      >取消</button>
                    </div>
                  </div>
                ) : exportPhase === 'confirming' ? (
                  <div style={{ padding: '10px 12px', fontSize: 12.5, color: 'var(--ink-2)' }}>
                    写入中…
                  </div>
                ) : (
                  <>
                    <div style={{ fontSize: 12, color: 'var(--ink-2)', marginBottom: 10, lineHeight: 1.55 }}>
                      LLM 已生成结构化档案；为提升分类准确率，下方两项请手选：
                    </div>
                    {expertExport && (
                      <div style={{
                        padding: '6px 10px', marginBottom: 10,
                        background: 'var(--paper)', border: '1px solid var(--line)', borderRadius: 4,
                        fontSize: 11.5, color: 'var(--ink-2)', lineHeight: 1.55,
                      }}>
                        上次导出：<code style={{ fontFamily: 'var(--mono)' }}>{expertExport.expert_id}</code>
                        {expertExport.exportedAt && `（${new Date(expertExport.exportedAt).toLocaleString('zh-CN')}）`}
                        。本次默认写回同一条（覆盖更新）；改选其它领域 / 等级会在新前缀下另建一条。
                      </div>
                    )}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 10 }}>
                      <label style={{ fontSize: 12, color: 'var(--ink-2)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        领域
                        <select
                          value={exportDomainCode}
                          onChange={(e) => setExportDomainCode(e.target.value)}
                          style={{
                            padding: '5px 8px', fontSize: 12,
                            border: '1px solid var(--line)', borderRadius: 4,
                            background: 'var(--paper)',
                          }}
                        >
                          {IMPORTABLE_DOMAINS.map((d) => (
                            <option key={d.code} value={d.code}>{d.icon} {d.code} · {d.name}</option>
                          ))}
                        </select>
                      </label>
                      <label style={{ fontSize: 12, color: 'var(--ink-2)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        等级
                        <select
                          value={exportLevel}
                          onChange={(e) => setExportLevel(e.target.value as 'senior' | 'domain')}
                          style={{
                            padding: '5px 8px', fontSize: 12,
                            border: '1px solid var(--line)', borderRadius: 4,
                            background: 'var(--paper)',
                          }}
                        >
                          <option value="senior">特级专家 (S-)</option>
                          <option value="domain">领域专家 ({exportDomainCode}-)</option>
                        </select>
                      </label>
                    </div>
                    {!isExpertMode && !result.fromCache && !persisted && (
                      <div style={{
                        padding: '6px 10px', marginBottom: 10,
                        background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 4,
                        fontSize: 11.5, color: '#854d0e',
                      }}>
                        可先点下方“保存到人物 metadata”留档，或直接点“预览写入 / 对比差异”。
                      </div>
                    )}
                    {exportErr && (
                      <div style={{
                        padding: '8px 10px', marginBottom: 10,
                        background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 4,
                        fontSize: 12, color: '#991b1b', lineHeight: 1.5,
                      }}>{exportErr}</div>
                    )}
                    <button
                      onClick={previewExport}
                      disabled={exportPhase === 'previewing'}
                      style={{
                        padding: '8px 16px', borderRadius: 4, fontSize: 12.5,
                        border: '1px solid #1A1410',
                        background: exportPhase === 'previewing' ? 'var(--paper-3)' : '#1A1410',
                        color: exportPhase === 'previewing' ? 'var(--ink-3)' : '#F0E8D6',
                        cursor: exportPhase === 'previewing' ? 'not-allowed' : 'pointer',
                        fontWeight: 500,
                      }}
                    >{exportPhase === 'previewing' ? '生成对比中…' : isExpertMode || expertExport ? '对比前后差异并更新' : '预览写入'}</button>
                  </>
                )}
              </div>
            </>
          )}
        </div>

        <div style={{
          padding: '12px 24px 16px', borderTop: '1px solid var(--line-2)',
          display: 'flex', alignItems: 'center', gap: 10,
        }}>
          {state === 'idle' && (
            <button
              type="button"
              disabled={sourcesLoading || (selectedMeetingIds.length === 0 && selectedKnowledgeIds.length === 0 && selectedAssetIds.length === 0)}
              onClick={() => { void generate(false, true); }}
              style={{
                padding: '7px 16px', borderRadius: 4, fontSize: 12.5, fontWeight: 500,
                border: '1px solid #1A1410',
                background: sourcesLoading || (selectedMeetingIds.length === 0 && selectedKnowledgeIds.length === 0 && selectedAssetIds.length === 0)
                  ? 'var(--paper-3)' : '#1A1410',
                color: sourcesLoading || (selectedMeetingIds.length === 0 && selectedKnowledgeIds.length === 0 && selectedAssetIds.length === 0)
                  ? 'var(--ink-3)' : '#F0E8D6',
                cursor: sourcesLoading || (selectedMeetingIds.length === 0 && selectedKnowledgeIds.length === 0 && selectedAssetIds.length === 0)
                  ? 'not-allowed' : 'pointer',
              }}
            >
              {sourcesLoading
                ? '加载清单中…'
                : `开始生成画像（${selectedMeetingIds.length} 会议 + ${selectedKnowledgeIds.length + selectedAssetIds.length} 文档）`}
            </button>
          )}
          {state === 'ok' && result && (
            <>
              {!isExpertMode && !result.fromCache && (
                <button
                  onClick={() => generate(true)}
                  disabled={persisting || persisted}
                  title="把当前画像写到 mn_people.metadata.llm_profile"
                  style={{
                    padding: '7px 14px', borderRadius: 4, fontSize: 12,
                    border: '1px solid var(--line)', cursor: persisting || persisted ? 'default' : 'pointer',
                    background: persisted ? 'var(--paper-3)' : 'var(--paper)',
                    color: persisted ? 'var(--ink-3)' : 'var(--ink)',
                  }}
                >{persisted ? '✓ 已保存到人物 metadata' : persisting ? '保存中…' : '保存到人物 metadata'}</button>
              )}
              <button
                onClick={() => generate(false)}
                title={result.fromCache ? '重新跑 LLM 生成新版本，覆盖前需手动点保存' : '丢弃当前结果重新生成'}
                style={{
                  padding: '7px 14px', borderRadius: 4, fontSize: 12,
                  border: '1px solid var(--line)', background: 'var(--paper)',
                  color: 'var(--ink-2)', cursor: 'pointer',
                }}
              >重新生成</button>
            </>
          )}
          <span style={{ flex: 1 }} />
          <button onClick={onClose} style={{
            padding: '7px 14px', borderRadius: 4, fontSize: 12,
            border: '1px solid var(--line)', background: 'var(--paper)', color: 'var(--ink-2)',
            cursor: 'pointer',
          }}>关闭</button>
        </div>
      </div>
    </div>
  );
}

export default PersonLLMProfileModal;
