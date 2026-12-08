// webapp/src/apps/ceo/planning/OkrCoveragePanel.tsx
// A5.1 CEO 规划台内嵌：OKR 覆盖度看板（已覆盖 / 弱覆盖 / 未覆盖 + 需补证据 KR + 概念锚定导入）
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ceoPlanningApi, type CeoOkrCoverageView, type OkrKrCoverageView } from './planningApi';

const STATUS_META: Record<OkrKrCoverageView['coverageStatus'], { label: string; bg: string; fg: string }> = {
  covered: { label: '已覆盖', bg: 'rgba(16, 185, 129, 0.16)', fg: '#6ee7b7' },
  weak: { label: '弱覆盖', bg: 'rgba(245, 158, 11, 0.16)', fg: '#fcd34d' },
  uncovered: { label: '未覆盖', bg: 'rgba(239, 68, 68, 0.18)', fg: '#fca5a5' },
};

export function OkrCoveragePanel({
  scopeId,
  canEdit,
  onStatusMessage,
}: {
  scopeId: string | null;
  canEdit: boolean;
  onStatusMessage?: (msg: string) => void;
}) {
  const [data, setData] = useState<CeoOkrCoverageView | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [objId, setObjId] = useState('O1');
  const [objTitle, setObjTitle] = useState('');
  const [krId, setKrId] = useState('O1-KR1');
  const [krTitle, setKrTitle] = useState('');
  const [conceptNames, setConceptNames] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await ceoPlanningApi.getOkrCoverage(scopeId);
      setData(res);
      if ((res.krs?.length ?? 0) === 0) setCollapsed(true);
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, [scopeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAddKr = async () => {
    if (!objId.trim() || !objTitle.trim() || !krId.trim() || !krTitle.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const names = conceptNames
        .split(/[,，、\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await ceoPlanningApi.saveOkrConfig([
        {
          id: krId.trim(),
          objectiveId: objId.trim(),
          objectiveTitle: objTitle.trim(),
          title: krTitle.trim(),
          anchorConceptIds: [],
          anchorConceptNames: names,
        },
      ]);
      onStatusMessage?.(`OKR 配置已保存（新增 ${res.inserted} / 更新 ${res.updated} / 锚定概念 ${res.anchoredCount}）`);
      setKrTitle('');
      setConceptNames('');
      setShowImport(false);
      await load();
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setSaving(false);
    }
  };

  const handlePreferredLine = async (id: string, lineKey: string) => {
    try {
      await ceoPlanningApi.setOkrPreferredLine(id, lineKey || null);
      onStatusMessage?.(`已更新 ${id} 的首选故事线`);
      await load();
    } catch (e: any) {
      setError(String(e?.message ?? e));
    }
  };

  return (
    <section
      data-testid="okr-coverage-panel"
      style={{
        borderRadius: 12,
        border: '1px solid rgba(217, 184, 142, 0.22)',
        background: 'rgba(20, 26, 36, 0.72)',
        padding: '14px 16px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <strong style={{ fontSize: 15, color: '#f4eee1' }}>OKR 概念覆盖度</strong>
          {data && (
            <span style={{ marginLeft: 10, fontSize: 12, color: 'rgba(244,238,225,0.68)' }}>
              覆盖率 <strong style={{ color: '#d9b88e' }}>{data.summary.coveragePct}%</strong> · 已覆盖 {data.summary.coveredKrs} · 弱覆盖 {data.summary.weakKrs} · 未覆盖 {data.summary.uncoveredKrs}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {canEdit && (
            <button
              type="button"
              onClick={() => setShowImport((v) => !v)}
              style={{
                fontSize: 12,
                background: 'rgba(217,184,142,0.14)',
                border: '1px solid rgba(217,184,142,0.35)',
                color: '#d9b88e',
                borderRadius: 6,
                padding: '3px 8px',
                cursor: 'pointer',
              }}
            >
              {showImport ? '取消录入' : '+ 录入 / 锚定 KR'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            style={{
              fontSize: 12,
              background: 'transparent',
              border: '1px solid rgba(244,238,225,0.2)',
              color: 'rgba(244,238,225,0.8)',
              borderRadius: 6,
              padding: '3px 8px',
              cursor: 'pointer',
            }}
          >
            {collapsed ? '展开 ▾' : '收起 ▴'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div style={{ color: '#fca5a5', fontSize: 12 }}>OKR 覆盖度加载失败：{error}</div>}
          {loading && !data && <div style={{ color: 'rgba(244,238,225,0.55)', fontSize: 12 }}>加载中…</div>}

          {showImport && canEdit && (
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                border: '1px solid rgba(217,184,142,0.28)',
                background: 'rgba(255,255,255,0.03)',
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <input value={objId} onChange={(e) => setObjId(e.target.value)} placeholder="O 编号 (O1)" style={inputStyle(90)} />
              <input value={objTitle} onChange={(e) => setObjTitle(e.target.value)} placeholder="Objective 标题" style={inputStyle(200)} />
              <input value={krId} onChange={(e) => setKrId(e.target.value)} placeholder="KR 编号 (O1-KR1)" style={inputStyle(120)} />
              <input value={krTitle} onChange={(e) => setKrTitle(e.target.value)} placeholder="KR 内容" style={inputStyle(220)} />
              <input
                value={conceptNames}
                onChange={(e) => setConceptNames(e.target.value)}
                placeholder="锚定概念名（逗号分隔，自动匹配注册表）"
                style={inputStyle(240)}
              />
              <button
                type="button"
                disabled={saving || !objTitle.trim() || !krTitle.trim()}
                onClick={() => void handleAddKr()}
                style={{
                  fontSize: 12,
                  padding: '4px 10px',
                  borderRadius: 6,
                  border: 0,
                  background: '#d9b88e',
                  color: '#17121e',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {saving ? '保存中…' : '保存 KR'}
              </button>
            </div>
          )}

          {data && data.summary.totalKrs === 0 && (
            <div style={{ fontSize: 12, color: 'rgba(244,238,225,0.55)' }}>
              当前工作区尚未配置 OKR 锚定条目。可点击右上角录入或经 <code>POST /api/v1/ceo/okr/config</code> 幂等导入。
            </div>
          )}

          {data && data.needsEvidenceKrs.length > 0 && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid rgba(245, 158, 11, 0.35)',
                background: 'rgba(245, 158, 11, 0.08)',
                fontSize: 12,
              }}
            >
              <strong style={{ color: '#fcd34d' }}>需补证据的 KR（{data.needsEvidenceKrs.length}）</strong>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {data.needsEvidenceKrs.slice(0, 8).map((kr) => (
                  <li key={kr.id} style={{ color: '#f4eee1' }}>
                    <span style={{ color: STATUS_META[kr.coverageStatus].fg, marginRight: 6 }}>
                      [{STATUS_META[kr.coverageStatus].label}]
                    </span>
                    <strong>{kr.id}</strong> {kr.title}
                    {kr.gapReason && <span style={{ color: 'rgba(244,238,225,0.6)', marginLeft: 6 }}>— {kr.gapReason}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {data && data.objectives.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {data.objectives.map((obj) => (
                <div
                  key={obj.objectiveId}
                  style={{
                    borderRadius: 8,
                    border: '1px solid rgba(244,238,225,0.12)',
                    background: 'rgba(255,255,255,0.025)',
                    padding: '10px 12px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong style={{ fontSize: 13.5, color: '#f4eee1' }}>
                      {obj.objectiveId} · {obj.objectiveTitle}
                    </strong>
                    <span style={{ fontSize: 12, color: '#d9b88e' }}>
                      {obj.coveredKrs}/{obj.totalKrs} 已覆盖 ({obj.coveragePct}%)
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {obj.krs.map((kr) => {
                      const st = STATUS_META[kr.coverageStatus];
                      return (
                        <div
                          key={kr.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            flexWrap: 'wrap',
                            padding: '6px 8px',
                            borderRadius: 6,
                            background: 'rgba(255,255,255,0.03)',
                            fontSize: 12,
                          }}
                        >
                          <div style={{ flex: '1 1 260px' }}>
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '1px 7px',
                                borderRadius: 999,
                                background: st.bg,
                                color: st.fg,
                                fontSize: 11,
                                marginRight: 6,
                              }}
                            >
                              {st.label}
                            </span>
                            <strong style={{ color: '#f4eee1' }}>{kr.id}</strong> {kr.title}
                            {kr.anchorConcepts.length > 0 && (
                              <span style={{ marginLeft: 8, color: 'rgba(244,238,225,0.55)', fontSize: 11 }}>
                                概念：{kr.anchorConcepts.map((c) => c.name).join(' / ')}
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                            {kr.matchedLines.slice(0, 2).map((line) => (
                              <Link
                                key={line.key}
                                to={`/knowledge/storylines/${encodeURIComponent(line.key)}`}
                                style={{ fontSize: 11, color: '#93c5fd', textDecoration: 'none' }}
                              >
                                {line.label} ({line.memberCount}) ↗
                              </Link>
                            ))}
                            {canEdit && data.availableLines.length > 0 && (
                              <select
                                aria-label={`${kr.id} 首选故事线`}
                                value={kr.preferredLineKey ?? ''}
                                onChange={(e) => void handlePreferredLine(kr.id, e.target.value)}
                                style={{
                                  fontSize: 11,
                                  background: '#0f0e15',
                                  color: '#f4eee1',
                                  border: '1px solid rgba(217,184,142,0.28)',
                                  borderRadius: 4,
                                  padding: '2px 6px',
                                }}
                              >
                                <option value="">自动匹配故事线</option>
                                {data.availableLines.map((l) => (
                                  <option key={l.key} value={l.key}>
                                    指定：{l.label}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function inputStyle(width: number): React.CSSProperties {
  return {
    width,
    fontSize: 12,
    padding: '4px 8px',
    borderRadius: 5,
    border: '1px solid rgba(217,184,142,0.28)',
    background: '#0f0e15',
    color: '#f4eee1',
  };
}
