// 02 · 时间复利星轨（The Compound Spine）
// 视觉语言：冷钛银灰 × 琥珀异常信号灯（瑞士精密仪器美学，90% 灰阶克制，只为异常点亮色彩）
// 空间布局：左轨 INBOUND（记得住） → 中轨 LEDGER & LINKS（连得上 & 跟得紧，视觉焦点） → 右轨 DECIDE & OUTBOUND（排得清 & 写得出）

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import { ceoPlanningApi } from '../../apps/ceo/planning/planningApi';
import { useAuth } from '../../contexts/AuthContext';
import { ceoPlanningLink } from '../../shared/appLinks';
import './layout-spine.css';
import {
  CEO_PRISM_ROOMS,
  DIRECTORY_GROUPS,
  fmtCount,
  isRoomDirty,
} from './portalShared';
import type { PortalLayoutProps } from './LayoutDossier';

type TimeSlice = 'today' | 'week' | 'quarter';

export function LayoutSpine({
  briefing,
  activeTasksCount,
  totalTasksCount,
  workspaceName,
  dateStamp,
  onOpenCommand,
}: PortalLayoutProps) {
  const navigate = useNavigate();
  const [slice, setSlice] = useState<TimeSlice>('today');
  const [focusTrack, setFocusTrack] = useState<'commitments' | 'relations'>('commitments');
  const { currentWorkspace } = useAuth();
  const { data: agenda, error: agendaError } = useSWR(
    slice === 'week' && currentWorkspace ? ['portal-week-agenda', currentWorkspace.id] : null,
    async () => (await ceoPlanningApi.getPlanning()).agenda.filter(item => item.state !== 'done'),
  );

  const dueThisWeek = briefing.commitmentsDueThisWeek ?? 0;
  const openCommitments = briefing.commitmentsTotal ?? 0;
  const dirtyCount = briefing.ceoDirtyItems.length;
  const allRelations =
    briefing.proposedRelations.length > 0 ? briefing.proposedRelations : briefing.activeRelations;

  const dueRatio =
    openCommitments > 0 ? Math.min(100, Math.round((dueThisWeek / openCommitments) * 100)) : 0;

  return (
    <div className="ps-wrap portal-reveal">
      {/* 精密仪器顶部状态轨 */}
      <div className="ps-rail">
        <div className="ps-rail-left">
          <span className="ps-beacon" />
          <span className="ps-rail-title">COMPOUND SPINE · 因果与复利中枢</span>
          <span className="ps-rail-meta">
            {workspaceName || '默认工作区'} · {dateStamp}
          </span>
        </div>

        <div className="ps-rail-right">
          <div className="ps-seg" role="group" aria-label="时间切片">
            {(
              [
                { id: 'today', label: '今日切片' },
                { id: 'week', label: '本周规划' },
                { id: 'quarter', label: '跨月演化' },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                type="button"
                className={`ps-seg-btn ${slice === s.id ? 'is-on' : ''}`}
                onClick={() => setSlice(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
          <button type="button" className="ps-cmd-mini" onClick={onOpenCommand}>
            检索实体或原话 <span>⌘K</span>
          </button>
        </div>
      </div>

      {/* 三轨因果流主舞台 */}
      <div className="ps-flow">
        {/* 左轨 · 01 INBOUND 记得住 */}
        <section className="ps-col">
          <div className="ps-col-head">
            <div>
              <span className="ps-col-idx">01</span>
              <strong>信号入水口 · 记得住</strong>
            </div>
            <span className="ps-col-count" title="会议总场次 · 近 30 天入库文档">
              {fmtCount(briefing.meetingsTotal)} 场 · {fmtCount(briefing.recentDocumentsTotal)} 文档
            </span>
          </div>

          <div className="ps-col-body">
            {briefing.recentSignals.length > 0 ? (
              briefing.recentSignals.slice(0, 4).map((m, idx) => (
                <button
                  key={m.key}
                  type="button"
                  className={`ps-node ${focusTrack === 'relations' && idx === 0 ? 'is-linked-blue' : ''}`}
                  onClick={() => navigate(m.href)}
                >
                  <div className="ps-node-k">
                    <span>{m.date || (m.source === 'meeting' ? '近期会议' : '近期文档')}</span>
                    <span className={m.source === 'document' ? 'ps-tag-doc' : 'ps-tag-neutral'}>{m.tag}</span>
                  </div>
                  <div className="ps-node-t">{m.title}</div>
                  <div className="ps-node-s">{m.note}</div>
                </button>
              ))
            ) : (
              <div className="ps-empty-node">
                暂无会议或文档。投入首段会议录音、逐字稿或研报素材后，这里会实时流入结构化事实与引文命中率。
              </div>
            )}
          </div>

          <div className="ps-col-foot">
            <button type="button" className="ps-btn-dashed" onClick={() => navigate('/meeting/new')}>
              + 投入新会议 / 研报素材
            </button>
            <div className="ps-foot-links">
              <button type="button" className="ps-text-link" onClick={() => navigate('/kb/documents')}>
                文档库 →
              </button>
              <button type="button" className="ps-text-link" onClick={() => navigate('/meeting/library')}>
                全部会议库 →
              </button>
            </div>
          </div>
        </section>

        {/* 中轨 · 02 LEDGER & LINKS 连得上 × 跟得紧（视觉重心） */}
        <section className="ps-col ps-col-center">
          <div className="ps-col-head">
            <div>
              <span className="ps-col-idx is-hot">02</span>
              <strong>活账本与跨会议因果 · 连得上 × 跟得紧</strong>
            </div>
            <span className="ps-col-badge">
              {slice === 'today' ? '高风险优先' : slice === 'week' ? '周度收口' : 'L2 演化网'}
            </span>
          </div>

          <div className="ps-col-body">
            {slice === 'week' && currentWorkspace && (
              <section className="ps-node" aria-label="本周安排">
                <div className="ps-node-k"><strong>本周安排</strong>
                  <button type="button" className="ps-text-link" onClick={() => navigate(ceoPlanningLink())}>打开规划台 →</button>
                </div>
                {agenda?.slice(0, 3).map(item => (
                  <div className="ps-node-t" key={item.sourceKey}>
                    {item.title}
                    {item.state === 'delegated' && <small className="ps-node-s"> · {item.owner} · {item.reviewOn} 回看</small>}
                  </div>
                ))}
                {agenda?.length === 0 && <div className="ps-node-s">本周暂无待推进或待回看的安排。</div>}
                {!agenda && <div className="ps-node-s" role="status">{agendaError ? '本周安排暂时无法读取。' : '正在读取本周安排…'}</div>}
              </section>
            )}
            {/* 承诺收口警报卡 */}
            <div
              className={`ps-node ps-node-ledger ${focusTrack === 'commitments' ? 'is-lit-amber' : ''}`}
              role="button"
              tabIndex={0}
              onMouseEnter={() => setFocusTrack('commitments')}
              onClick={() => navigate('/meeting/axes/projects')}
              onKeyDown={(e) => e.key === 'Enter' && navigate('/meeting/axes/projects')}
            >
              <div className="ps-node-k">
                <span className="ps-pill-amber">承诺账本水位</span>
                <span>
                  {dueThisWeek > 0 ? `本周到期 ${dueThisWeek} 条` : `共 ${fmtCount(briefing.commitmentsTotal)} 条在途`}
                </span>
              </div>
              <div className="ps-node-t">
                {dueThisWeek > 0
                  ? `${dueThisWeek} 条承诺本周内必须收口，避免停留在默认跟踪态`
                  : openCommitments > 0
                    ? `共 ${openCommitments} 条承诺已纳入追踪，开放问题 ${fmtCount(briefing.openQuestionsTotal)} 条`
                    : '承诺账本已清空——进入项目轴查看全部决策与假设'}
              </div>
              <div className="ps-meter">
                <div className="ps-meter-track">
                  <div className="ps-meter-amber" style={{ width: `${Math.max(dueRatio, dueThisWeek > 0 ? 18 : 6)}%` }} />
                </div>
                <span className="ps-meter-label">
                  {briefing.longUnresolvedQuestions
                    ? `其中 ${briefing.longUnresolvedQuestions} 个长期未决问题`
                    : '点击进入项目轴核销状态'}
                </span>
              </div>
            </div>

            {/* L2 跨会议关系演化列表 */}
            {allRelations.length > 0 ? (
              allRelations.slice(0, 3).map((rel) => (
                <div
                  key={rel.id}
                  className={`ps-node ${focusTrack === 'relations' ? 'is-linked-blue' : ''}`}
                  role="button"
                  tabIndex={0}
                  onMouseEnter={() => setFocusTrack('relations')}
                  onClick={() => navigate('/meeting/review/relations')}
                  onKeyDown={(e) => e.key === 'Enter' && navigate('/meeting/review/relations')}
                >
                  <div className="ps-node-k">
                    <span className="ps-pill-blue">
                      L2 {rel.relLabel} · {rel.status === 'proposed' ? '待复核' : '已激活'}
                    </span>
                    <span>{rel.meetingDate || '跨会议'}</span>
                  </div>
                  <div className="ps-node-t">
                    {rel.srcText} ⇄ {rel.dstText}
                  </div>
                  <div className="ps-node-s">
                    {rel.quote ? `原话：“${rel.quote}”` : `${rel.srcTypeLabel} → ${rel.dstTypeLabel} · 点击核对原话引文`}
                  </div>
                </div>
              ))
            ) : (
              <div
                className="ps-node"
                role="button"
                tabIndex={0}
                onClick={() => navigate('/meeting/longitudinal')}
                onKeyDown={(e) => e.key === 'Enter' && navigate('/meeting/longitudinal')}
              >
                <div className="ps-node-k">
                  <span className="ps-pill-blue">跨会议关系网</span>
                  <span>L2 纵向追踪</span>
                </div>
                <div className="ps-node-t">查看信念漂移与决策演化树</div>
                <div className="ps-node-s">
                  跨会议的推翻、证实、证伪关系会自动进入复核队列并标注原话时间戳。
                </div>
              </div>
            )}

            {/* 知识库复利节点 */}
            <div
              className="ps-node"
              role="button"
              tabIndex={0}
              onClick={() => navigate('/content-library/wiki')}
              onKeyDown={(e) => e.key === 'Enter' && navigate('/content-library/wiki')}
            >
              <div className="ps-node-k">
                <span className="ps-tag-neutral">知识复利底座 · ATLAS</span>
                <span>
                  {fmtCount(briefing.factsTotal)} 事实 · {fmtCount(briefing.entitiesTotal)} 实体
                </span>
              </div>
              <div className="ps-node-t">进入 Wiki 物化空间与实体知识图谱</div>
              <div className="ps-node-s">让新决策自动挂载历史研报与事实证据，不再重复研究同一问题。</div>
            </div>
          </div>
        </section>

        {/* 右轨 · 03 DECIDE & OUTPUT 排得清 × 想得深 × 写得出 */}
        <section className="ps-col">
          <div className="ps-col-head">
            <div>
              <span className="ps-col-idx">03</span>
              <strong>决策与出舱 · 排得清</strong>
            </div>
            <span className="ps-col-count">{dirtyCount > 0 ? `${dirtyCount} 待刷新` : '已同步'}</span>
          </div>

          <div className="ps-col-body">
            {/* CEO 六棱镜热区矩阵 */}
            <div className="ps-node ps-node-dark">
              <div className="ps-node-k">
                <span style={{ color: '#D9B88E' }}>CEO 六棱镜 · 决策室</span>
                <button
                  type="button"
                  className="ps-dark-link"
                  onClick={() => navigate('/ceo/internal/ceo/panorama')}
                >
                  全景画板 →
                </button>
              </div>
              <div className="ps-prism-grid">
                {CEO_PRISM_ROOMS.map((room) => {
                  const dirty = isRoomDirty(briefing.ceoDirtyRooms, room.key);
                  return (
                    <button
                      key={room.key}
                      type="button"
                      className={`ps-prism-cell ${dirty ? 'is-dirty' : ''}`}
                      onClick={() => navigate(room.to)}
                    >
                      <span>{room.label}</span>
                      {dirty && <span className="ps-prism-dot" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 专家智囊 */}
            <button type="button" className="ps-node" onClick={() => navigate('/expert-debate')}>
              <div className="ps-node-k">
                <span className="ps-tag-neutral">智囊传唤 · 想得深</span>
                <span>多视角校验</span>
              </div>
              <div className="ps-node-t">带着眼前的分歧传唤专家顾问团</div>
              <div className="ps-node-s">调用专家库、心智模型与反方辩论，回溯检验历史判断。</div>
            </button>

            {/* 内容生产外延（虚线低调） */}
            <button type="button" className="ps-node ps-node-ext" onClick={() => navigate('/tasks')}>
              <div className="ps-node-k">
                <span>OUTBOUND · 写得出</span>
                <span>{activeTasksCount > 0 ? `${activeTasksCount} 进行中` : `共 ${totalTasksCount}`}</span>
              </div>
              <div className="ps-node-t">把已验证洞见转入蓝军写作台 →</div>
              <div className="ps-node-s">3×3×2 蓝军交叉评审 · 排在主链路之后的复利输出</div>
            </button>
          </div>
        </section>
      </div>

      {/* 底部极简索引 */}
      <footer className="ps-directory">
        {DIRECTORY_GROUPS.map((g) => (
          <div key={g.title}>
            <div className="ps-dir-title">{g.title}</div>
            <div className="ps-dir-links">
              {g.links.map((lk) => (
                <button key={lk.to} type="button" className="ps-dir-link" onClick={() => navigate(lk.to)}>
                  {lk.label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </footer>
    </div>
  );
}
