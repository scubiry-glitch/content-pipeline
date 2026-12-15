// ProfileSourcesPicker — 供画像弹窗选择「会议纪要清单 + 专家知识材料 + 知识库文档」送入抽取引擎。

import { useState } from 'react';
import type { ProfileSourcesCatalog } from '../../api/meetingNotes';

export function ProfileSourcesPicker({
  catalog,
  loading,
  open,
  onOpenChange,
  selectedMeetingIds,
  selectedKnowledgeIds,
  selectedAssetIds,
  onToggleMeeting,
  onSelectAllMeetings,
  onClearMeetings,
  onToggleKnowledge,
  onToggleAsset,
  onSearchDocs,
  onRegenerate,
  actionMode = 'regenerate',
  busy,
}: {
  catalog: ProfileSourcesCatalog | null;
  loading: boolean;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  selectedMeetingIds: string[];
  selectedKnowledgeIds: string[];
  selectedAssetIds: string[];
  onToggleMeeting: (id: string) => void;
  onSelectAllMeetings?: () => void;
  onClearMeetings?: () => void;
  onToggleKnowledge: (id: string) => void;
  onToggleAsset: (id: string) => void;
  onSearchDocs: (q: string) => void;
  onRegenerate: () => void;
  /** 'start' = 首次选好原料启动生成；'regenerate' = 已有结果后按新勾选项重新生成 */
  actionMode?: 'start' | 'regenerate';
  busy: boolean;
}) {
  const [docQuery, setDocQuery] = useState('');

  const mCount = selectedMeetingIds.length;
  const kCount = selectedKnowledgeIds.length;
  const aCount = selectedAssetIds.length;
  const totalDocs = kCount + aCount;
  const canSubmit = !busy && !loading && (mCount > 0 || totalDocs > 0);

  return (
    <div style={{
      marginBottom: 12,
      border: '1px solid var(--line)',
      borderRadius: 6,
      background: 'var(--paper-2)',
    }}>
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '9px 12px',
          border: 0,
          background: 'transparent',
          cursor: 'pointer',
          fontSize: 12,
          color: 'var(--ink-2)',
          textAlign: 'left',
        }}
      >
        <span>
          <strong>抽取原料清单</strong>
          <span style={{ marginLeft: 8, color: 'var(--ink-3)', fontFamily: 'var(--mono)', fontSize: 11 }}>
            {loading
              ? '加载清单中…'
              : `会议纪要 ${mCount}/${catalog?.meetings.length ?? 0} 场 · 专家材料 ${kCount}/${catalog?.knowledgeSources.length ?? 0} 份 · 知识库补充 ${aCount} 篇`}
          </span>
        </span>
        <span style={{ fontSize: 11, color: 'var(--ink-3)' }}>{open ? '收起 ▲' : '选择会议/文档 ▼'}</span>
      </button>

      {open && (
        <div style={{
          padding: '10px 12px 12px',
          borderTop: '1px solid var(--line-2)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}>
          {loading && !catalog ? (
            <div style={emptyHintStyle}>正在加载关联会议纪要清单、专家材料与知识库文档…</div>
          ) : !catalog ? (
            <div style={emptyHintStyle}>暂未能加载原料清单，可直接点下方按钮尝试生成或关闭重试。</div>
          ) : (
            <>
              {/* 1) 会议纪要清单 */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                  <span style={subHeadingStyle}>会议纪要清单（{mCount} / {catalog.meetings.length}）</span>
                  {catalog.meetings.length > 0 && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      {onSelectAllMeetings && (
                        <button type="button" onClick={onSelectAllMeetings} style={miniActionStyle}>全选</button>
                      )}
                      {onClearMeetings && (
                        <button type="button" onClick={onClearMeetings} style={miniActionStyle}>清空</button>
                      )}
                    </div>
                  )}
                </div>
                {catalog.meetings.length === 0 ? (
                  <div style={emptyHintStyle}>暂无关联会议纪要，可直接勾选下方知识材料或知识库文档。</div>
                ) : (
                  <div style={scrollListStyle}>
                    {catalog.meetings.map((m) => (
                      <label key={m.id} style={checkRowStyle}>
                        <input
                          type="checkbox"
                          checked={selectedMeetingIds.includes(m.id)}
                          onChange={() => onToggleMeeting(m.id)}
                        />
                        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                          {m.date ? <code style={{ fontFamily: 'var(--mono)', fontSize: 10.5, color: 'var(--ink-3)', marginRight: 6 }}>{m.date}</code> : null}
                          {m.title}
                        </span>
                        {m.hasAnalysis && <span style={pillStyle}>含纪要</span>}
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* 2) 专家知识材料 */}
              {catalog.knowledgeSources.length > 0 && (
                <div>
                  <div style={subHeadingStyle}>专家知识材料（{kCount} / {catalog.knowledgeSources.length}）</div>
                  <div style={scrollListStyle}>
                    {catalog.knowledgeSources.map((k) => (
                      <label key={k.id} style={checkRowStyle}>
                        <input
                          type="checkbox"
                          checked={selectedKnowledgeIds.includes(k.id)}
                          onChange={() => onToggleKnowledge(k.id)}
                        />
                        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{k.title}</span>
                        {k.assetId && <span style={pillStyle}>已入库</span>}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* 3) 补充知识库文档 */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                  <span style={subHeadingStyle}>补充知识库文档（已选 {aCount} 篇）</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input
                      type="text"
                      value={docQuery}
                      onChange={(e) => setDocQuery(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') onSearchDocs(docQuery); }}
                      placeholder="按标题搜知识库…"
                      style={{
                        padding: '3px 8px', fontSize: 11.5, borderRadius: 4,
                        border: '1px solid var(--line)', background: 'var(--paper)', width: 150,
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => onSearchDocs(docQuery)}
                      style={miniActionStyle}
                    >搜索</button>
                  </div>
                </div>
                {catalog.workspaceDocs.length === 0 ? (
                  <div style={emptyHintStyle}>当前工作区暂无可选知识库文档。</div>
                ) : (
                  <div style={scrollListStyle}>
                    {catalog.workspaceDocs.map((d) => (
                      <label key={d.id} style={checkRowStyle}>
                        <input
                          type="checkbox"
                          checked={selectedAssetIds.includes(d.id)}
                          onChange={() => onToggleAsset(d.id)}
                        />
                        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{d.title}</span>
                        <span style={pillStyle}>{d.type}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                  {mCount === 0 && totalDocs === 0
                    ? '请至少勾选 1 场会议或 1 篇文档'
                    : actionMode === 'start'
                    ? '确认勾选项后点击右侧按钮启动 LLM 抽取'
                    : '调整勾选项后可按新原料重新抽取'}
                </span>
                <button
                  type="button"
                  disabled={!canSubmit}
                  onClick={onRegenerate}
                  style={{
                    padding: '6px 14px', borderRadius: 4, fontSize: 12, fontWeight: 500,
                    border: '1px solid #1A1410',
                    background: !canSubmit ? 'var(--paper-3)' : '#1A1410',
                    color: !canSubmit ? 'var(--ink-3)' : '#F0E8D6',
                    cursor: !canSubmit ? 'not-allowed' : 'pointer',
                  }}
                >
                  {busy
                    ? '生成中…'
                    : actionMode === 'start'
                    ? `开始生成画像（${mCount} 会议 + ${totalDocs} 文档）`
                    : `按已选原料重新生成（${mCount} 会议 + ${totalDocs} 文档）`}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

const subHeadingStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--ink-2)',
  marginBottom: 4,
};

const emptyHintStyle: React.CSSProperties = {
  fontSize: 11.5,
  color: 'var(--ink-3)',
  padding: '4px 0',
};

const miniActionStyle: React.CSSProperties = {
  padding: '2px 7px',
  fontSize: 11,
  borderRadius: 4,
  cursor: 'pointer',
  border: '1px solid var(--line)',
  background: 'var(--paper)',
  color: 'var(--ink-2)',
};

const scrollListStyle: React.CSSProperties = {
  maxHeight: 150,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: '6px 8px',
  background: 'var(--paper)',
  border: '1px solid var(--line-2)',
  borderRadius: 4,
};

const checkRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  fontSize: 12,
  color: 'var(--ink-2)',
  cursor: 'pointer',
};

const pillStyle: React.CSSProperties = {
  fontSize: 10,
  fontFamily: 'var(--mono)',
  padding: '1px 5px',
  borderRadius: 3,
  background: 'var(--paper-2)',
  border: '1px solid var(--line-2)',
  color: 'var(--ink-3)',
  flex: 'none',
};
