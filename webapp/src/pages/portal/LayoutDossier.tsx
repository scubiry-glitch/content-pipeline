// 01 · 首席参谋案头（The Chief-of-Staff Desk）
// 视觉语言：宣纸青黛 × 朱砂批注（精装内参感）
// 空间布局：左 62% 今日决策简报（高风险承诺 / 跨会议关系 / 周规划） × 右 38% 主链路脊椎（会议→账本→规划 + 常驻底座 + 低调外延工坊）

import { useNavigate } from 'react-router-dom';
import './layout-dossier.css';
import {
  CEO_PRISM_ROOMS,
  DIRECTORY_GROUPS,
  fmtCount,
  isRoomDirty,
  PORTAL_SHORTCUTS,
  portalLedger,
} from './portalShared';
import type { PortalBriefingData } from './usePortalBriefing';

export interface PortalLayoutProps {
  briefing: PortalBriefingData;
  activeTasksCount: number;
  totalTasksCount: number;
  displayName: string;
  workspaceName?: string;
  greeting: string;
  dateStamp: string;
  dateStampCn: string;
  weekNo: number;
  defaultAct: 'morning' | 'noon' | 'dusk';
  onOpenCommand: () => void;
}

export function LayoutDossier({
  briefing,
  activeTasksCount,
  totalTasksCount,
  displayName,
  workspaceName,
  greeting,
  dateStamp,
  weekNo,
}: PortalLayoutProps) {
  const navigate = useNavigate();

  const dueThisWeek = briefing.commitmentsDueThisWeek ?? 0;
  const openCommitments = briefing.commitmentsTotal ?? 0;
  const dirtyCount = briefing.ceoDirtyItems.length;
  const topRelations =
    briefing.proposedRelations.length > 0
      ? briefing.proposedRelations.slice(0, 2)
      : briefing.activeRelations.slice(0, 2);
  const latestMeeting = briefing.recentMeetings[0] ?? null;

  // 合成一句基于真实数据的参谋长态势头题（绝不编造）
  const headlineParts: string[] = [];
  if (dueThisWeek > 0) headlineParts.push(`本周 ${dueThisWeek} 项承诺进入收口窗口`);
  else if (openCommitments > 0) headlineParts.push(`账本中有 ${openCommitments} 条承诺持续跟踪`);
  if (briefing.proposedRelations.length > 0) {
    headlineParts.push(`${briefing.proposedRelations.length} 条跨会议关系待人工复核`);
  } else if (dirtyCount > 0) {
    headlineParts.push(`CEO 六棱镜有 ${dirtyCount} 处新信号待刷新`);
  }
  const hasHeadlineSignals = headlineParts.length > 0;

  return (
    <div className="pd-wrap portal-reveal">
      {/* 刊头分隔带 */}
      <div className="pd-masthead">
        <div className="pd-masthead-left">
          <span className="pd-issue-tag">
            CHIEF-OF-STAFF BRIEFING · WEEK {String(weekNo).padStart(2, '0')} · {dateStamp}
          </span>
          <h1 className="pd-headline">
            {hasHeadlineSignals ? (
              <>
                {greeting}{displayName ? `，${displayName}` : ''}：
                <em>{headlineParts[0]}</em>
                {headlineParts[1] ? `，${headlineParts[1]}。` : '。'}
              </>
            ) : (
              <>
                {greeting}{displayName ? `，${displayName}` : ''}：
                <em>案头清朗</em>，主链路已就绪。
              </>
            )}
          </h1>
          <p className="pd-deck">
            自动为主、复核为辅——只把需要你拍板的高风险承诺、跨会议碰撞与战略偏移推到桌前，其余交由系统静默沉淀。
          </p>
        </div>

        <div className="pd-vault-card">
          <div className="pd-vault-badge">
            <span className="pd-vault-dot" />
            <span>PRIVATE VAULT · RLS 租户隔离</span>
          </div>
          <div className="pd-vault-row">
            <span>当前工作区</span>
            <strong>{workspaceName || '个人工作空间'}</strong>
          </div>
          <div className="pd-vault-row">
            <span>开放问题 / 久未决</span>
            <strong>
              {fmtCount(briefing.openQuestionsTotal)} / {fmtCount(briefing.longUnresolvedQuestions)}
            </strong>
          </div>
          <div className="pd-vault-row">
            <span>本周新增判断</span>
            <strong>{fmtCount(briefing.newJudgmentsTotal)}</strong>
          </div>
        </div>
      </div>

      {/* 主体两栏：左 62% 参谋简报 × 右 38% 主链路脊椎 */}
      <div className="pd-grid">
        {/* 左栏 · 今日决策简报 */}
        <section className="pd-dossier">
          <div className="pd-sec-head">
            <span>§01 · 今日决策简报（60 秒批阅）</span>
            <button type="button" className="pd-inline-link" onClick={() => navigate('/meeting/today')}>
              展开今日全部信号 →
            </button>
          </div>

          {/* 条目 1：承诺与风险账本 */}
          <article className="pd-brief-item" onClick={() => navigate(portalLedger)}>
            <div className="pd-brief-meta">
              <span className={`pd-stamp ${dueThisWeek > 0 ? 'pd-stamp-red' : 'pd-stamp-ink'}`}>
                {dueThisWeek > 0 ? '高风险 · 跟得紧' : '账本状态 · 跟得紧'}
              </span>
              <span className="pd-cite">进入项目与承诺轴 ↗</span>
            </div>
            <h2 className="pd-brief-title">
              {dueThisWeek > 0
                ? `${dueThisWeek} 项承诺本周到期（账本共 ${openCommitments} 条待跟踪）`
                : openCommitments > 0
                  ? `账本现有 ${openCommitments} 条承诺处于跟踪中，可逐项推进至终态`
                  : '尚无待跟进承诺——投入首场会议录音后自动提取承诺与责任人'}
            </h2>
            <p className="pd-brief-sub">
              承诺不再沉睡在零散纪要里：每条均绑定原话出处、负责人与截止窗口，只对到期或出现风险的条目发起提醒。
            </p>
          </article>

          {/* 条目 2：跨会议关系与原话溯源 */}
          {topRelations.length > 0 ? (
            topRelations.map((rel) => (
              <article
                key={rel.id}
                className="pd-brief-item"
                onClick={() =>
                  navigate(
                    rel.status === 'proposed'
                      ? '/meeting/review/relations'
                      : rel.meetingId
                        ? `/meeting/${rel.meetingId}/a`
                        : '/meeting/longitudinal',
                  )
                }
              >
                <div className="pd-brief-meta">
                  <span className="pd-stamp pd-stamp-ink">
                    L2 跨会议 · {rel.relLabel}
                  </span>
                  <span className="pd-cite">
                    [{rel.meetingDate || '历史关联'}
                    {rel.turn !== null ? ` · 原话 #${rel.turn}` : ' · 原话溯源'} ↗]
                  </span>
                </div>
                <h2 className="pd-brief-title">
                  {rel.srcTypeLabel}「{rel.srcText}」{rel.relLabel}了 {rel.dstTypeLabel}「{rel.dstText}」
                </h2>
                <p className="pd-brief-sub">
                  {rel.quote
                    ? `原话摘录：“${rel.quote}”`
                    : rel.meetingTitle
                      ? `来源会议：《${rel.meetingTitle}》`
                      : '点击进入关系复核台核对原话并确认演化状态'}
                </p>
              </article>
            ))
          ) : (
            <article className="pd-brief-item" onClick={() => navigate('/meeting/review/relations')}>
              <div className="pd-brief-meta">
                <span className="pd-stamp pd-stamp-ink">跨时间演化 · 连得上</span>
                <span className="pd-cite">[关系复核队列 ↗]</span>
              </div>
              <h2 className="pd-brief-title">
                当前无待复核的跨会议冲突或推翻关系
              </h2>
              <p className="pd-brief-sub">
                当新会议中的决策、假设或判断与历史记录产生推翻、证伪或推进关系时，参谋部会自动提取原话引文并推送至此。
              </p>
            </article>
          )}

          {/* 条目 3：周规划与注意力校准 */}
          <article className="pd-brief-item" onClick={() => navigate('/ceo/internal/ceo/compass')}>
            <div className="pd-brief-meta">
              <span className="pd-stamp pd-stamp-teal">周规划 · 排得清</span>
              <span className="pd-cite">[进入 30 分钟规划 · 罗盘 →]</span>
            </div>
            <h2 className="pd-brief-title">
              {dirtyCount > 0
                ? `CEO 六棱镜收到 ${dirtyCount} 条新业务信号，建议刷新并校准本周战略重心`
                : '六间决策棱镜已同步——随时进入罗盘或全景画板校准本周注意力分配'}
            </h2>
            <div className="pd-prism-strip">
              {CEO_PRISM_ROOMS.map((room) => {
                const dirty = isRoomDirty(briefing.ceoDirtyRooms, room.key);
                return (
                  <button
                    key={room.key}
                    type="button"
                    className={`pd-prism-pill ${dirty ? 'is-dirty' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate(room.to);
                    }}
                  >
                    <span className="pd-prism-dot" style={{ background: room.color }} />
                    <span>{room.label}</span>
                    {dirty && <span className="pd-prism-flag">新</span>}
                  </button>
                );
              })}
            </div>
          </article>

          {/* 近期会议速览行 */}
          {briefing.recentMeetings.length > 0 && (
            <div className="pd-recent-strip">
              <div className="pd-recent-label">近期已入库会议</div>
              <div className="pd-recent-list">
                {briefing.recentMeetings.slice(0, 3).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className="pd-recent-item"
                    onClick={() => navigate(`/meeting/${m.id}/a`)}
                  >
                    <span className="pd-recent-date">{m.date || '—'}</span>
                    <span className="pd-recent-title">{m.title}</span>
                    <span>→</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* 右栏 · 参谋部功能室脊椎（显性优先级） */}
        <aside className="pd-wing">
          <div>
            <div className="pd-sec-head">
              <span>§02 · 主链路三室（优先）</span>
              <span className="pd-hint-mono">会议 1 · 规划 2</span>
            </div>

            <div className="pd-spine">
              <button type="button" className="pd-room" onClick={() => navigate('/meeting/today')}>
                <div className="pd-room-main">
                  <div className="pd-room-kicker">01 · 记得住 · SIGNAL</div>
                  <div className="pd-room-title">会议理解与信号捕捉</div>
                  <div className="pd-room-sub">
                    {latestMeeting
                      ? `最新：《${latestMeeting.title}》`
                      : `共 ${fmtCount(briefing.meetingsTotal)} 场档案 · Staged 极速解析`}
                  </div>
                </div>
                <span className="pd-room-badge">{fmtCount(briefing.meetingsTotal)}</span>
              </button>

              <button
                type="button"
                className={`pd-room ${dueThisWeek > 0 ? 'pd-room-hot' : ''}`}
                onClick={() => navigate(portalLedger)}
              >
                <div className="pd-room-main">
                  <div className="pd-room-kicker">02 · 跟得紧 · LEDGER</div>
                  <div className="pd-room-title">承诺、决策与假设账本</div>
                  <div className="pd-room-sub">
                    {dueThisWeek > 0
                      ? `${dueThisWeek} 项本周到期 · ${openCommitments} 条在途`
                      : `${fmtCount(briefing.commitmentsTotal)} 条承诺 · ${briefing.proposedRelations.length} 条待复核`}
                  </div>
                </div>
                <span className={`pd-room-badge ${dueThisWeek > 0 ? 'is-alert' : ''}`}>
                  {dueThisWeek > 0 ? `${dueThisWeek} DUE` : '账本'}
                </span>
              </button>

              <button type="button" className="pd-room pd-room-ceo" onClick={() => navigate('/ceo/internal/ceo')}>
                <div className="pd-room-main">
                  <div className="pd-room-kicker">03 · 排得清 · PLANNING</div>
                  <div className="pd-room-title">CEO 六棱镜驾驶舱</div>
                  <div className="pd-room-sub">
                    {dirtyCount > 0
                      ? `${dirtyCount} 项视图待刷新 · 罗盘 / 作战室 / 全景`
                      : '六间决策室与全景画板 · 30 分钟周复盘'}
                  </div>
                </div>
                <span className="pd-room-badge">{dirtyCount > 0 ? `${dirtyCount} 新` : '6 室'}</span>
              </button>
            </div>

            <div className="pd-quick-add">
              <button type="button" className="pd-btn-primary" onClick={() => navigate('/meeting/new')}>
                + 投入新会议 / 逐字稿
              </button>
              <button type="button" className="pd-btn-ghost" onClick={() => navigate('/ceo/internal/ceo/panorama')}>
                全景画板
              </button>
            </div>
          </div>

          {/* 常驻底座：知识图谱 + 专家顾问 */}
          <div className="pd-base-section">
            <div className="pd-sec-head">
              <span>§03 · 常驻底座（记忆与智囊）</span>
              <span className="pd-hint-mono">知识库 3 · 专家 4</span>
            </div>
            <div className="pd-base-grid">
              <button type="button" className="pd-mini-card" onClick={() => navigate(PORTAL_SHORTCUTS['3'])}>
                <div className="pd-mini-kicker">连得上 · MEMORY</div>
                <div className="pd-mini-title">知识库与图谱</div>
                <div className="pd-mini-sub">
                  {fmtCount(briefing.factsTotal)} 事实 · {fmtCount(briefing.entitiesTotal)} 实体
                </div>
              </button>
              <button type="button" className="pd-mini-card" onClick={() => navigate('/expert-library')}>
                <div className="pd-mini-kicker">想得深 · COUNCIL</div>
                <div className="pd-mini-title">传唤专家顾问团</div>
                <div className="pd-mini-sub">多视角辩论与历史判断校验</div>
              </button>
            </div>
          </div>

          {/* 外延工坊：按 WHY.md 降权置底 */}
          <button type="button" className="pd-ext-bar" onClick={() => navigate('/tasks')}>
            <div>
              <span className="pd-ext-kicker">05 · 写得出 · 外延工坊</span>
              <div className="pd-ext-title">内容生产流水线 · 3×3×2 蓝军评审</div>
            </div>
            <span className="pd-ext-stat">
              {activeTasksCount > 0 ? `${activeTasksCount} 进行中` : `共 ${totalTasksCount} 项`} →
            </span>
          </button>
        </aside>
      </div>

      {/* 底部极简索引带 */}
      <footer className="pd-directory">
        {DIRECTORY_GROUPS.map((g) => (
          <div key={g.title}>
            <div className="pd-dir-title">{g.title}</div>
            <div className="pd-dir-links">
              {g.links.map((lk) => (
                <button key={lk.to} type="button" className="pd-dir-link" onClick={() => navigate(lk.to)}>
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
