import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Icon, MonoMeta, SectionLabel } from './_atoms';
import { FlowExperts, type MnRoleId } from '../../apps/meeting/new-meeting/MeetingExperts';
import { meetingNotesApi, type MeetingRunMode } from '../../api/meetingNotes';
import { bindingsApi } from '../../api/client';
import { meetingDetailLink } from '../../shared/appLinks';
import { useAuth } from '../../contexts/AuthContext';
import { FlowProcessing } from '../../apps/meeting/new-meeting/MeetingProgress';
import { ImportMeetingJson, exportJsonHint } from '../../apps/meeting/new-meeting/ImportMeetingJson';
import '../../apps/meeting/new-meeting/new-meeting.css';

function FlowUpload({ onNext, onUploaded, onScopesSelected, onRunQueued }: {
  onRunQueued: (runId: string) => void;
  onNext: () => void;
  onUploaded: (assetId: string | null) => void;
  onScopesSelected?: (scopes: Array<{ id: string; kind: string; name: string }>) => void;
}) {
  const normalizePath = (p: string) =>
    p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const [mode, setMode] = useState<'files' | 'folder' | 'recent' | 'json'>('files');
  // 分析模式（透传到 upload 的 mode 字段）：默认 auto = 服务端策略（重要会议 → claude-cli，其余 → staged）
  const [analysisMode, setAnalysisMode] = useState<Exclude<MeetingRunMode, 'multi-axis'> | 'auto' | 'custom'>('auto');
  // 「重要会议」手动勾选：勾上 → important=true；不勾 → 交给服务端自动识别
  const [markImportant, setMarkImportant] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadDone, setUploadDone] = useState(false);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [uploadIssue, setUploadIssue] = useState<string | null>(null);
  const [uploadedName, setUploadedName] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState('');
  const [bindingFolder, setBindingFolder] = useState(false);
  const [folderHint, setFolderHint] = useState<string | null>(null);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState<string | null>(null);
  const [recentItems, setRecentItems] = useState<Array<{
    id: string;
    t: string;
    title: string;
    n: string;
    assetId: string | null;
    /** 'succeeded' | 'failed' | 'running' | 'queued' | 'cancelled' | null（未跑过） */
    runState: string | null;
    /** 最后一次 run 跑出的时间 */
    runFinishedAt: string | null;
  }>>([]);
  const [selectedRecentId, setSelectedRecentId] = useState<string | null>(null);
  const [folderPreviewLoading, setFolderPreviewLoading] = useState(false);
  const [folderPreviewError, setFolderPreviewError] = useState<string | null>(null);
  const [folderPreviewItems, setFolderPreviewItems] = useState<string[]>([]);
  const [activeBindingId, setActiveBindingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInFlight = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const navigate = useNavigate();
  const [jsonImporting, setJsonImporting] = useState(false);
  // Scope pre-binding
  const [scopePickerKind, setScopePickerKind] = useState<'project' | 'client' | 'topic' | null>(null);
  const [scopeOptions, setScopeOptions] = useState<Array<{ id: string; name: string; slug: string }>>([]);
  const [scopeError, setScopeError] = useState(false);
  const [scopeLoading, setScopeLoading] = useState(false);
  const [selectedScopes, setSelectedScopes] = useState<Array<{ id: string; kind: string; name: string }>>([]);

  useEffect(() => {
    if (!scopePickerKind) return;
    let cancelled = false;
    setScopeError(false);
    setScopeLoading(true);
    setScopeOptions([]);
    meetingNotesApi.listScopes({ kind: scopePickerKind })
      .then(r => { if (!cancelled) setScopeOptions(r.items ?? []); })
      .catch(() => { if (!cancelled) setScopeError(true); })
      .finally(() => { if (!cancelled) setScopeLoading(false); });
    return () => { cancelled = true; };
  }, [scopePickerKind]);

  // 相关方（client）多选：点选项=勾选/取消勾选，列表保持展开；项目/主题单选（替换）。
  // opt=null 表示清空该 kind 的全部已选。
  const handleScopeToggle = useCallback((kind: 'project' | 'client' | 'topic', opt: { id: string; name: string } | null) => {
    if (!opt) {
      const next = selectedScopes.filter((s) => s.kind !== kind);
      setSelectedScopes(next);
      onScopesSelected?.(next);
      return;
    }
    let next: Array<{ id: string; kind: string; name: string }>;
    if (kind === 'client') {
      next = selectedScopes.some((s) => s.id === opt.id)
        ? selectedScopes.filter((s) => s.id !== opt.id)
        : [...selectedScopes, { id: opt.id, kind, name: opt.name }];
    } else {
      next = [...selectedScopes.filter((s) => s.kind !== kind), { id: opt.id, kind, name: opt.name }];
    }
    setSelectedScopes(next);
    if (kind !== 'client') setScopePickerKind(null); // 单选类型选完收起列表
    onScopesSelected?.(next);
  }, [selectedScopes, onScopesSelected]);

  const btnPrimary: React.CSSProperties = {
    padding: '9px 18px', border: '1px solid var(--ink)', background: 'var(--ink)',
    color: 'var(--paper)', borderRadius: 5, fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: 'var(--sans)',
  };
  const btnGhost: React.CSSProperties = {
    padding: '9px 18px', border: '1px solid var(--line)', background: 'var(--paper)',
    color: 'var(--ink-2)', borderRadius: 5, fontSize: 13, cursor: 'pointer', fontFamily: 'var(--sans)',
  };

  async function handleFiles(files: FileList | null) {
    if (!files?.length || uploadInFlight.current) return;
    if (files.length > 1) {
      setUploadIssue('一次只能上传一份会议资料，请选择一个文件。');
      return;
    }
    const file = files[0];
    if (/\.tsx?$/i.test(file.name)) {
      setUploadIssue(exportJsonHint);
      return;
    }
    setUploadedName(file.name);
    setUploadDone(false);
    setSelectedAssetId(null);
    setUploadIssue(null);
    uploadInFlight.current = true;
    setUploading(true);
    onUploaded(null);
    try {
      const custom = analysisMode === 'custom';
      // 分组随上传一起提交，服务端在分析入队之前绑定
      const result = await meetingNotesApi.uploadMeetingTask(file, custom ? 'auto' : analysisMode, {
        important: analysisMode === 'auto' && markImportant,
        autoParse: !custom,
        scopeIds: selectedScopes.map((s) => s.id),
      });
      if (!active.current) return;
      if (result.scopeBindings?.failed.length) {
        console.warn('部分分组绑定失败', result.scopeBindings.failed);
      }
      const assetId = result.import.assetIds[0];
      if (!assetId) throw new Error(result.import.errorMessage || '未能导入这份会议资料');
      if (!custom && result.duplicateOf) {
        navigate(meetingDetailLink(result.duplicateOf));
        return;
      }
      const run = result.runs.find(entry => entry.assetId === assetId);
      if (!custom && !run) throw new Error('文件已入库，生成任务未入队。可从历史中选择该文件重试。');
      setSelectedAssetId(assetId);
      onUploaded(assetId);
      if (run) {
        onRunQueued(run.id);
      } else {
        onNext();
      }
    } catch (e) {
      setUploadIssue(e instanceof Error ? e.message : '上传请求失败');
    } finally {
      uploadInFlight.current = false;
      if (fileInputRef.current) fileInputRef.current.value = '';
      setUploading(false);
      setUploadDone(true);
    }
  }

  async function handleBindFolder() {
    const path = normalizePath(folderPath);
    if (!path || bindingFolder) return;
    setBindingFolder(true);
    setFolderHint(null);
    try {
      const listed = await bindingsApi.getAll();
      if (!active.current) return;
      let binding = (listed ?? []).find((b: any) =>
        normalizePath(String(b?.path ?? '')) === path,
      );
      if (!binding) {
        binding = await bindingsApi.create({
          name: `Meeting Folder · ${path.split('/').filter(Boolean).slice(-1)[0] || 'meeting-notes'}`,
          path,
          auto_import: true,
        });
      }
      if (!active.current) return;
      let scanned = true;
      try {
        await bindingsApi.scan(binding.id);
      } catch {
        scanned = false;
      }
      if (!active.current) return;
      setActiveBindingId(binding.id);
      setSelectedAssetId(null);
      onUploaded(null);
      setUploadDone(true);
      setFolderHint(scanned ? '已绑定目录，扫描后可从历史记录中选择资料。' : '目录已绑定，但扫描未完成，请重试。');
    } catch (e) {
      const msg = e instanceof Error ? e.message : '目录绑定失败';
      setFolderHint(msg);
    } finally {
      setBindingFolder(false);
    }
  }

  useEffect(() => {
    if (mode !== 'folder') return;
    const path = normalizePath(folderPath);
    if (!path) {
      setFolderPreviewItems([]);
      setFolderPreviewError(null);
      setFolderPreviewLoading(false);
      setActiveBindingId(null);
      return;
    }
    let cancelled = false;
    setFolderPreviewLoading(true);
    setFolderPreviewError(null);
    const loadPreview = async () => {
      try {
        let bindingId = activeBindingId;
        if (!bindingId) {
          const all = await bindingsApi.getAll();
          if (cancelled) return;
          const matched = (all ?? []).find((b: any) => normalizePath(String(b?.path ?? '')) === path);
          if (!matched) {
            setFolderPreviewItems([]);
            return;
          }
          bindingId = matched.id;
          setActiveBindingId(matched.id);
        }
        let latest: string[] = [];
        // scan 后 tracked_files 可能稍后落库，短轮询几次避免误报“暂无文件”
        for (let i = 0; i < 4; i += 1) {
          if (cancelled) return;
          const filesResp = await bindingsApi.listFiles(bindingId, { limit: 50, offset: 0 });
          latest = (filesResp.items ?? []).map((f: any) =>
            String(f.relative_path ?? f.path ?? f.file_path ?? '').trim(),
          ).filter(Boolean);
          if (latest.length > 0) break;
          await new Promise((r) => setTimeout(r, 800));
        }
        if (!cancelled) setFolderPreviewItems(latest);
      } catch (err: unknown) {
        if (cancelled) return;
        setFolderPreviewError(err instanceof Error ? err.message : '读取目录预览失败');
        setFolderPreviewItems([]);
      } finally {
        if (!cancelled) setFolderPreviewLoading(false);
      }
    };
    void loadPreview();
    return () => { cancelled = true; };
  }, [mode, folderPath, activeBindingId]);

  useEffect(() => {
    if (mode !== 'recent') return;
    let cancelled = false;
    setRecentLoading(true);
    setRecentError(null);
    // 改用 /meetings 直接拉真实文件名 + last_run 状态。之前走 /sources/history
    // 显示的是导入批次抽象（"导入 succeeded · source ABCDEF12"），看不出文件名也
    // 看不出有没生成。
    meetingNotesApi.listMeetings({ limit: 30 })
      .then((r: any) => {
        if (cancelled) return;
        if (r.meta?.display_state === 'degraded') throw new Error('历史资料暂时无法加载');
        const items: any[] = Array.isArray(r) ? r : (r.items ?? []);
        const mapped = items.map((m: any, idx: number) => {
          const dt = Date.parse(m.created_at);
          const timeLabel = !Number.isFinite(dt) ? '—' : new Date(dt).toLocaleString('zh-CN', {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
          });
          const lastRun = m.last_run || null;
          const parts: string[] = [];
          if (m.attendee_count) parts.push(`${m.attendee_count} 人`);
          if (m.duration_min) parts.push(`${m.duration_min} 分钟`);
          if (m.meeting_kind) parts.push(m.meeting_kind);
          return {
            id: m.id ?? `meeting-${idx}`,
            t: timeLabel,
            title: m.title || '(未命名)',
            n: parts.length > 0 ? parts.join(' · ') : '—',
            assetId: m.id ?? null,
            runState: lastRun?.state ?? null,
            runFinishedAt: lastRun?.finished_at ?? null,
          };
        });
        setRecentItems(mapped);
      })
      .catch(() => {
        if (cancelled) return;
        setRecentError('历史资料暂时无法加载。');
        setRecentItems([]);
      })
      .finally(() => { if (!cancelled) setRecentLoading(false); });
    return () => { cancelled = true; };
  }, [mode, historyAttempt]);

  const changeSource = (next: typeof mode) => {
    if (mode === next) return;
    setSelectedRecentId(null);
    setSelectedAssetId(null);
    setUploadDone(false);
    setUploadIssue(null);
    setScopePickerKind(null);
    onUploaded(null);
    setMode(next);
  };

  return (
    <section className="meeting-import">
      <header>
        <h1>选择会议资料</h1>
        <p>上传录音、文字稿或笔记，生成会议纪要。已有分析结果可直接导入。</p>
      </header>
      <div className="mn-segments mn-source" role="group" aria-label="资料来源">
        {([['files', '上传文件'], ['folder', '绑定目录'], ['recent', '从历史中选'], ['json', 'JSON 导入']] as const)
          .map(([id, label]) => (
            <button key={id} disabled={uploading || bindingFolder || jsonImporting} aria-pressed={mode === id}
              onClick={() => changeSource(id)}>{label}</button>
          ))}
      </div>

      {mode === 'files' && (
        <>
          <div className="mn-analysis-mode">
            <label>分析方式
              <select aria-label="分析方式" disabled={uploading} value={analysisMode}
                onChange={event => setAnalysisMode(event.target.value as typeof analysisMode)}>
                <option value="auto">自动选择（推荐）</option>
                <option value="claude-cli">深度分析 · Claude CLI</option>
                <option value="api-oneshot">一次生成 · API</option>
                <option value="staged">分层分析</option>
                <option value="custom">自选专家与生成方式</option>
              </select>
            </label>
            {analysisMode === 'auto' && (
              <label title="标记为重要会议时优先使用深度分析">
                <input type="checkbox" disabled={uploading} checked={markImportant} onChange={e => setMarkImportant(e.target.checked)} />
                重要会议
              </label>
            )}
          </div>
          <input ref={fileInputRef} type="file" hidden accept=".m4a,.mp3,.wav,.docx,.md,.txt,.pdf,.vtt,.srt"
            onChange={e => handleFiles(e.target.files)} />
          <button type="button" className="mn-upload-target" disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); void handleFiles(e.dataTransfer.files); }}>
            <span><Icon name="upload" size={24} /></span>
            <strong>{uploading ? '正在上传 ' + uploadedName : uploadIssue ? '重新选择文件' : '选择文件或拖放到这里'}</strong>
            <span>支持 M4A、MP3、WAV、DOCX、MD、TXT、PDF、VTT 和 SRT</span>
            <span>{analysisMode === 'custom' ? '上传后选择专家与生成方式' : '每次上传一份，上传后自动生成纪要'}</span>
          </button>
          {uploadIssue && <p role="alert">{uploadIssue}</p>}
        </>
      )}

      {mode === 'folder' && (
        <div className="mn-import-pair">
          <div style={{ background: 'var(--paper)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '18px 20px' }}>
            <SectionLabel>目录绑定</SectionLabel>
            <input
              value={folderPath}
              aria-label="会议目录路径"
              disabled={bindingFolder}
              onChange={(e) => {
                setFolderPath(e.target.value);
                setActiveBindingId(null);
                setFolderHint(null);
                setFolderPreviewItems([]);
              }}
              placeholder="/absolute/path/to/meetings"
              style={{
                marginTop: 12, width: '100%', padding: '12px 14px',
                background: 'var(--paper-2)', borderRadius: 6, fontFamily: 'var(--mono)',
                fontSize: 12, border: '1px solid var(--line-2)',
              }}
            />
            <div style={{ fontSize: 12, color: 'var(--ink-3)', marginTop: 10, lineHeight: 1.6 }}>
              填写服务器可访问的目录路径。绑定后会扫描目录，并持续索引新增文件。
            </div>
            <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={handleBindFolder}
                disabled={bindingFolder || !folderPath.trim()}
                style={{
                  padding: '8px 12px', borderRadius: 4, border: '1px solid var(--ink)',
                  background: 'var(--ink)', color: 'var(--paper)', fontSize: 12,
                  opacity: bindingFolder || !folderPath.trim() ? 0.5 : 1,
                  cursor: bindingFolder || !folderPath.trim() ? 'not-allowed' : 'pointer',
                }}
              >
                {bindingFolder ? '绑定中…' : '绑定并索引'}
              </button>
              {folderHint && (
                <span style={{ fontSize: 12, color: 'var(--ink-3)', alignSelf: 'center' }}>{folderHint}</span>
              )}
            </div>
          </div>
          <div style={{ background: 'var(--paper)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '18px 20px' }}>
            <SectionLabel>目录内容 · 预览</SectionLabel>
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column' }}>
              {folderPreviewLoading && (
                <div style={{ fontSize: 12, color: 'var(--ink-3)', padding: '8px 4px' }}>加载目录文件中…</div>
              )}
              {!folderPreviewLoading && folderPreviewError && (
                <div style={{ fontSize: 12, color: 'var(--ink-3)', padding: '8px 4px' }}>读取失败: {folderPreviewError}</div>
              )}
              {!folderPreviewLoading && !folderPreviewError && folderPreviewItems.length === 0 && (
                <div style={{ fontSize: 12, color: 'var(--ink-3)', padding: '8px 4px' }}>
                  暂无可预览文件（请先完成绑定并确认目录下有可索引文件）
                </div>
              )}
              {!folderPreviewLoading && !folderPreviewError && folderPreviewItems.map((f, i) => (
                <div key={i} style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '8px 4px',
                  borderTop: i === 0 ? 'none' : '1px solid var(--line-2)', fontSize: 12.5,
                }}>
                  <Icon name="ledger" size={13} style={{ color: 'var(--ink-3)' }} />
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}>{f}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {mode === 'recent' && (
        <div style={{ flex: 1, background: 'var(--paper)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '4px 0' }}>
          {recentLoading && (
            <div style={{ padding: '22px 20px', fontSize: 12, color: 'var(--ink-3)' }}>正在读取历史记录…</div>
          )}
          {!recentLoading && recentError && (
            <div role="alert" style={{ padding: '22px 20px' }}>
              {recentError}<button onClick={() => setHistoryAttempt(n => n + 1)}>重试</button>
            </div>
          )}
          {!recentLoading && !recentError && recentItems.length === 0 && (
            <div style={{ padding: '22px 20px', fontSize: 12, color: 'var(--ink-3)' }}>暂无历史导入记录</div>
          )}
          {!recentLoading && !recentError && recentItems.map((x, i) => {
            // 已生成 / 失败 / 未跑 状态徽章
            const badge = x.runState === 'succeeded'
              ? { label: '已生成', color: '#15803d', bg: '#dcfce7' }
              : x.runState === 'failed'
                ? { label: '失败', color: '#991b1b', bg: '#fee2e2' }
                : x.runState === 'running' || x.runState === 'queued'
                  ? { label: '进行中', color: '#1d4ed8', bg: '#dbeafe' }
                  : x.runState === 'cancelled'
                    ? { label: '取消', color: '#525252', bg: '#f5f5f5' }
                    : null;  // 没跑过 → 不显示徽章
            return (
              <button type="button" className="mn-history-row" key={x.id}
                aria-label={'选择' + x.title}
                aria-pressed={selectedRecentId === x.id}
                onClick={() => {
                  setSelectedRecentId(x.id);
                  setSelectedAssetId(x.assetId);
                  onUploaded(x.assetId);
                  setUploadDone(Boolean(x.assetId));
                }}
                style={{
                padding: '14px 20px', borderTop: i === 0 ? 'none' : '1px solid var(--line-2)',
                background: selectedRecentId === x.id ? 'var(--paper-2)' : 'transparent',
                cursor: 'pointer',
              }}>
                <MonoMeta>{x.t}</MonoMeta>
                <div style={{ fontFamily: 'var(--serif)', fontSize: 15, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.title}</div>
                <div>
                  {badge && (
                    <span style={{
                      display: 'inline-block', padding: '2px 8px', fontSize: 11, fontWeight: 500,
                      borderRadius: 4, color: badge.color, background: badge.bg,
                    }}>{badge.label}</span>
                  )}
                </div>
                <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{x.n}</div>
                {selectedRecentId === x.id ? <Icon name="check" size={16} /> : <span />}
              </button>
            );
          })}
        </div>
      )}

      {mode === 'json' && <ImportMeetingJson importing={jsonImporting} setImporting={setJsonImporting} />}

      {/* ── Scope pre-binding ─────────────────────────────── */}
      {(mode === 'files' || mode === 'recent') && (
      <div className="mn-import-scope" style={{ marginTop: 2, display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12.5, color: 'var(--ink-3)', paddingTop: 5, flexShrink: 0 }}>关联到</span>
        {(['project', 'client', 'topic'] as const).map(k => {
          const labels = { project: '项目', client: '相关方', topic: '主题' } as const;
          const active = scopePickerKind === k;
          const hasSelection = selectedScopes.some(s => s.kind === k);
          return (
            <button key={k} disabled={uploading}
              onClick={() => { setScopePickerKind(active ? null : k); }}
              style={{
                padding: '4px 12px', border: '1px solid var(--line)', borderRadius: 999, fontSize: 12,
                background: (active || hasSelection) ? 'var(--ink)' : 'var(--paper)',
                color: (active || hasSelection) ? 'var(--paper)' : 'var(--ink-2)',
                cursor: 'pointer',
              }}
            >{labels[k]}{k === 'client' && hasSelection ? ` ×${selectedScopes.filter(s => s.kind === 'client').length}` : ''}</button>
          );
        })}
        {selectedScopes.map(s => (
          <span key={s.id} style={{ fontSize: 12, padding: '4px 10px', borderRadius: 999, background: 'var(--accent-soft)', color: 'oklch(0.35 0.1 40)', border: '1px solid oklch(0.85 0.08 40)', display: 'flex', alignItems: 'center', gap: 6 }}>
            ✓ {s.name}
            <button disabled={uploading} aria-label={'取消关联' + s.name} onClick={() => handleScopeToggle(s.kind as 'project' | 'client' | 'topic', s.kind === 'client' ? s : null)} style={{ border: 0, background: 'transparent', cursor: 'pointer', color: 'inherit', fontSize: 11, padding: 0, lineHeight: 1 }}>✕</button>
          </span>
        ))}
        {scopePickerKind && (
          <div style={{ width: '100%', marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {scopeLoading
              ? <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>加载中…</span>
              : scopeOptions.length === 0
                ? <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>{scopeError ? '分组读取失败，请重新选择分组类型。' : '还没有可关联的分组'}</span>
                : scopeOptions.map(opt => {
                    const picked = scopePickerKind === 'client' && selectedScopes.some(s => s.id === opt.id);
                    return (
                      <button key={opt.id} disabled={uploading} onClick={() => handleScopeToggle(scopePickerKind, opt)}
                        style={{ padding: '4px 12px', border: '1px solid var(--line)', borderRadius: 4, background: picked ? 'var(--ink)' : 'var(--paper)', color: picked ? 'var(--paper)' : 'var(--ink-2)', fontSize: 12, cursor: 'pointer' }}
                      >{picked ? '✓ ' : ''}{opt.name}</button>
                    );
                  })
            }
          </div>
        )}
      </div>
      )}

      {mode === 'recent' && (
        <div className="mn-import-actions">
          <button style={btnPrimary} onClick={onNext} disabled={!uploadDone || !selectedAssetId}>继续选择专家</button>
        </div>
      )}
      {mode === 'folder' && activeBindingId && (
        <div className="mn-import-actions">
          <button style={btnGhost} disabled={bindingFolder} onClick={() => changeSource('recent')}>查看历史资料</button>
        </div>
      )}
      {mode === 'recent' && selectedRecentId && !selectedAssetId && (
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--ink-3)' }}>
          该记录没有可用的会议资料，请选择其他记录。
        </div>
      )}
    </section>
  );
}

// ── Main export ──────────────────────────────────────────────────────────────

export function NewMeeting() {
  const { currentWorkspace } = useAuth();
  return currentWorkspace ? <MeetingWizard key={currentWorkspace.id} /> : <p>请先选择工作区。</p>;
}

function MeetingWizard() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // 任务进度以地址栏为准，刷新、回退和再次点击「新建」都能切换到正确页面。
  const runId = searchParams.get('runId');
  const [step, setStep] = useState<1 | 2>(1);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const setRunId = (nextId: string | null) => {
    if (!active.current) return;
    const next = new URLSearchParams(searchParams);
    if (nextId) {
      setStep(1);
      next.set('runId', nextId);
    } else next.delete('runId');
    setSearchParams(next, { replace: true });
  };
  const [assetId, setAssetId] = useState<string | null>(null);
  const [preBoundScopes, setPreBoundScopes] = useState<Array<{ id: string; kind: string; name: string }>>([]);
  const [lastSubmitBody, setLastSubmitBody] = useState<{
    presetId: string;
    expertIds: string[];
    expertRoles: Record<MnRoleId, string[]>;
    mode: MeetingRunMode;
  } | null>(null);

  useEffect(() => {
    if (!runId && step === 1) {
      setLastSubmitBody(null);
      setPreBoundScopes([]);
      setAssetId(null);
    }
  }, [runId, step]);

  async function handleSubmit(body: {
    presetId: string;
    expertIds: string[];
    expertRoles: Record<MnRoleId, string[]>;
    mode: MeetingRunMode;
  }): Promise<boolean> {
    setLastSubmitBody(body);
    if (!assetId) {
      console.warn('enqueue skipped: missing assetId (no uploaded/recent meeting file selected)');
      return false;
    }
    try {
      const parsed: { ok?: boolean; reason?: string } = await meetingNotesApi.parseMeeting(assetId);
      if (!active.current) return false;
      if (!parsed?.ok) {
        console.warn('parseMeeting failed:', parsed);
        return false;
      }
      // 解析成功后按 meeting scope 发起 run，避免落到 library 级“空跑成功”
      const scope = { kind: 'meeting', id: assetId };
      // 仅传非空角色：避免后端拿到空数组时去查不存在的 expertId
      const cleanedRoles: { people?: string[]; projects?: string[]; knowledge?: string[] } = {};
      if (body.expertRoles.people.length)    cleanedRoles.people = body.expertRoles.people;
      if (body.expertRoles.projects.length)  cleanedRoles.projects = body.expertRoles.projects;
      if (body.expertRoles.knowledge.length) cleanedRoles.knowledge = body.expertRoles.knowledge;
      // 先绑分组、再入队：上传时已按当时的选择绑定过；这里补上之后改动的选择（重复绑定无副作用）
      if (preBoundScopes.length && assetId) {
        await Promise.all(preBoundScopes.map((s) =>
          meetingNotesApi.bindMeeting(s.id, assetId, 'pre-bound-at-creation')
            .catch((err) => console.warn('绑定会议失败', err))));
      }
      if (!active.current) return false;
      const r: { runId?: string; ok?: boolean } = await meetingNotesApi.enqueueRun({
        scope,
        axis: 'all',
        preset: body.presetId,
        triggeredBy: 'new-meeting-wizard',
        mode: body.mode,
        ...(Object.keys(cleanedRoles).length > 0 ? { expertRoles: cleanedRoles } : {}),
      });
      if (r.runId) {
        setRunId(r.runId);
        return true;
      }
      console.warn('enqueueRun returned no runId:', r);
      return false;
    } catch (e) {
      console.warn('enqueueRun failed:', e);
      return false;
    }
  }

  return (
    <div style={{ width: '100%', height: '100%' }}>
      {!runId && step === 1 && <FlowUpload onNext={() => setStep(2)} onUploaded={setAssetId} onScopesSelected={setPreBoundScopes} onRunQueued={setRunId} />}
      {!runId && step === 2 && <FlowExperts onBack={() => setStep(1)} onSubmit={handleSubmit} />}
      {runId && (
        <FlowProcessing
          key={runId}
          onFallbackRun={id => { setLastSubmitBody(null); setRunId(id); }}
          onBack={() => { setRunId(null); setStep(assetId ? 2 : 1); }}
          runId={runId}
          onViewRun={(rid) => navigate(`/meeting/generation-center?run=${encodeURIComponent(rid)}`)}
          onGoMultiView={(mid) => navigate(meetingDetailLink(mid))}
          onAssetIdRecovered={(id) => setAssetId(id)}
          onRunMetaRecovered={({ preset, mode }) => {
            if (!lastSubmitBody) {
              setLastSubmitBody({ presetId: preset, expertIds: [], expertRoles: { people: [], projects: [], knowledge: [] }, mode });
            }
          }}
          onRetry={lastSubmitBody ? () => handleSubmit(lastSubmitBody) : undefined}
        />
      )}
    </div>
  );
}

export default NewMeeting;
