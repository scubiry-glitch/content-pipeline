// 03 · 深海指挥台（The War-Table & Command Bar）
// 视觉语言：深松夜墨 × 磨砂铜金 × 翡翠微光（私人座舱仪器盘，区别于 CEO 的紫黑剧场风）
// 空间布局：顶部参谋指令穹顶 + 左 70% 决策仪器盘（2×2 异常与水位） + 右 30% 1–5 空间电梯与 RLS 隐私盾牌

import { useNavigate } from 'react-router-dom';
import { ceoPlanningLink } from '../../shared/appLinks';
import './layout-command.css';
import {
  CEO_PRISM_ROOMS,
  DIRECTORY_GROUPS,
  fmtCount,
  isRoomDirty,
  PORTAL_SHORTCUTS,
  portalCommitments,
} from './portalShared';
import type { PortalLayoutProps } from './LayoutDossier';

export function LayoutCommand({
  briefing,
  activeTasksCount,
  totalTasksCount,
  displayName,
  workspaceName,
  greeting,
  dateStamp,
  onOpenCommand,
}: PortalLayoutProps) {
  const navigate = useNavigate();

  const dueThisWeek = briefing.commitmentsDueThisWeek ?? 0;
  const openCommitments = briefing.commitmentsTotal ?? 0;
  const dirtyCount = briefing.ceoDirtyItems.length;
  const latestMeeting = briefing.recentMeetings[0] ?? null;
  const leadRelation = briefing.proposedRelations[0] ?? briefing.activeRelations[0] ?? null;

  const duePct =
    openCommitments > 0 ? Math.min(100, Math.round((dueThisWeek / openCommitments) * 100)) : 0;
  const unresolvedPct =
    (briefing.openQuestionsTotal ?? 0) > 0
      ? Math.min(100, Math.round(((briefing.longUnresolvedQuestions ?? 0) / (briefing.openQuestionsTotal ?? 1)) * 100))
      : 0;

  return (
    <div className="pc-wrap portal-reveal">
      {/* 顶部居中 · 参谋指令穹顶 */}
      <section className="pc-omni">
        <div className="pc-omni-meta">
          <span>
            COMMAND DECK · {greeting}
            {displayName ? `，${displayName}` : ''}
          </span>
          <span>{dateStamp}</span>
        </div>

        <button type="button" className="pc-omni-bar" onClick={onOpenCommand}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
          </svg>
          <span className="pc-omni-placeholder">
            向参谋部下达指令、查原话出处，或直达任意决策房间…
          </span>
          <span className="pc-omni-kbd">⌘K · DIRECT</span>
        </button>

        <div className="pc-intent-chips">
          <button
            type="button"
            className="pc-chip pc-chip-gold"
            onClick={() => navigate(ceoPlanningLink())}
          >
            ✦ 启动本周 30 分钟复盘
          </button>
          <button
            type="button"
            className="pc-chip"
            onClick={() => navigate(portalCommitments())}
          >
            人物轴 · 全部承诺
          </button>
          <button
            type="button"
            className="pc-chip"
            onClick={() => navigate('/meeting/review/relations')}
          >
            复核跨会议关系 {briefing.proposedRelations.length > 0 ? `(${briefing.proposedRelations.length})` : ''}
          </button>
          <button
            type="button"
            className="pc-chip"
            onClick={() => navigate('/meeting/new')}
          >
            + 投喂新会议
          </button>
          <button
            type="button"
            className="pc-chip"
            onClick={() => navigate('/expert-debate')}
          >
            召见专家辩论
          </button>
        </div>
      </section>

      {/* 主体 7:3 战略态势台 */}
      <div className="pc-main">
        {/* 左 70% · 2×2 精密仪器盘（非模块卡片） */}
        <section className="pc-instruments">
          {/* 仪器 1：承诺水位仪 */}
          <article className="pc-gauge" onClick={() => navigate(portalCommitments(dueThisWeek))}>
            <div className="pc-g-head">
              <span>01 · COMMITMENT WATERLINE</span>
              <span className={dueThisWeek > 0 ? 'pc-status-alert' : 'pc-status-ok'}>
                {dueThisWeek > 0 ? `● ${dueThisWeek} DUE` : '● STABLE'}
              </span>
            </div>
            <div className="pc-g-num">
              {fmtCount(briefing.commitmentsTotal)}
              <span className="pc-g-unit"> 条在途承诺</span>
            </div>
            <div className="pc-bar-row">
              <span>本周到期占比</span>
              <div className="pc-track">
                <div className="pc-fill-gold" style={{ width: `${Math.max(duePct, dueThisWeek > 0 ? 15 : 4)}%` }} />
              </div>
              <span className="pc-mono">{duePct}%</span>
            </div>
            <div className="pc-g-sub">
              {dueThisWeek > 0 ? '查看本周到期承诺的负责人、截止时间和来源会议。' : '进入人物轴查看全部承诺。'}
            </div>
          </article>

          {/* 仪器 2：注意力与开放问题仪 */}
          <article className="pc-gauge" onClick={() => navigate('/ceo/internal/ceo/panorama')}>
            <div className="pc-g-head">
              <span>02 · OPEN QUESTIONS & PRISM</span>
              <span className={dirtyCount > 0 ? 'pc-status-gold' : 'pc-status-ok'}>
                {dirtyCount > 0 ? `${dirtyCount} DIRTY` : 'SYNCED'}
              </span>
            </div>
            <div className="pc-bar-stack">
              <div className="pc-bar-row">
                <span className="pc-bar-lbl">开放问题</span>
                <div className="pc-track">
                  <div className="pc-fill-jade" style={{ width: `${Math.min(100, (briefing.openQuestionsTotal ?? 0) * 8 + 12)}%` }} />
                </div>
                <span className="pc-mono">{fmtCount(briefing.openQuestionsTotal)}</span>
              </div>
              <div className="pc-bar-row">
                <span className="pc-bar-lbl">长期未决</span>
                <div className="pc-track">
                  <div className="pc-fill-red" style={{ width: `${Math.max(unresolvedPct, (briefing.longUnresolvedQuestions ?? 0) > 0 ? 16 : 4)}%` }} />
                </div>
                <span className="pc-mono">{fmtCount(briefing.longUnresolvedQuestions)}</span>
              </div>
              <div className="pc-bar-row">
                <span className="pc-bar-lbl">新增判断</span>
                <div className="pc-track">
                  <div className="pc-fill-gold" style={{ width: `${Math.min(100, (briefing.newJudgmentsTotal ?? 0) * 12 + 12)}%` }} />
                </div>
                <span className="pc-mono">{fmtCount(briefing.newJudgmentsTotal)}</span>
              </div>
            </div>
            <div className="pc-prism-dots">
              {CEO_PRISM_ROOMS.map((r) => {
                const dirty = isRoomDirty(briefing.ceoDirtyRooms, r.key);
                return (
                  <span key={r.key} className={`pc-pdot ${dirty ? 'is-dirty' : ''}`}>
                    <i style={{ background: r.color }} />
                    {r.label}
                  </span>
                );
              })}
            </div>
          </article>

          {/* 仪器 3：跨会议关系雷达 */}
          <article
            className="pc-gauge"
            onClick={() => navigate(leadRelation ? '/meeting/review/relations' : '/meeting/longitudinal')}
          >
            <div className="pc-g-head">
              <span>03 · L2 CROSS-MEETING RADAR</span>
              <span>{briefing.proposedRelations.length} PENDING</span>
            </div>
            <div className="pc-g-title">
              {leadRelation
                ? `${leadRelation.srcText}「${leadRelation.relLabel}」${leadRelation.dstText}`
                : '跨会议演化网已就绪'}
            </div>
            <div className="pc-g-sub">
              {leadRelation?.quote
                ? `原话：“${leadRelation.quote}”`
                : '跨会议推翻、证伪与推进关系自动附带原话引文，杜绝无源编造。'}
            </div>
          </article>

          {/* 仪器 4：最新入库与记忆规模 */}
          <article
            className="pc-gauge"
            onClick={() => navigate(latestMeeting ? `/meeting/${latestMeeting.id}/a` : '/meeting/new')}
          >
            <div className="pc-g-head">
              <span>04 · LATEST INGESTION</span>
              <span className="pc-status-ok">{briefing.latestRunLabel || 'STAGED'}</span>
            </div>
            <div className="pc-g-title">
              {latestMeeting ? latestMeeting.title : '等待投入首场会议'}
            </div>
            <div className="pc-g-sub">
              会议档案 {fmtCount(briefing.meetingsTotal)} 场 · 知识图谱 {fmtCount(briefing.factsTotal)} 事实 /{' '}
              {fmtCount(briefing.entitiesTotal)} 实体
            </div>
          </article>
        </section>

        {/* 右 30% · 空间电梯 + 隐私盾牌 */}
        <aside className="pc-dock">
          <div className="pc-g-head" style={{ marginBottom: 4 }}>
            <span>ROOMS · 空间电梯</span>
            <span>KEYS 1–5</span>
          </div>

          <button type="button" className="pc-elev is-primary" onClick={() => navigate('/meeting/today')}>
            <div>
              <div className="pc-elev-t">会议纪要与今日跟进</div>
              <div className="pc-elev-s">记得住 · 跟得紧</div>
            </div>
            <span className="pc-key">1</span>
          </button>

          <button type="button" className="pc-elev is-primary" onClick={() => navigate('/ceo/internal/ceo')}>
            <div>
              <div className="pc-elev-t">CEO 六棱镜规划</div>
              <div className="pc-elev-s">排得清 · 六间决策室</div>
            </div>
            <span className="pc-key">2</span>
          </button>

          <button type="button" className="pc-elev" onClick={() => navigate(PORTAL_SHORTCUTS['3'])}>
            <div>
              <div className="pc-elev-t">知识库与关系网</div>
              <div className="pc-elev-s">故事线 · 文档 · 图谱</div>
            </div>
            <span className="pc-key">3</span>
          </button>

          <button type="button" className="pc-elev" onClick={() => navigate('/expert-library')}>
            <div>
              <div className="pc-elev-t">专家顾问团</div>
              <div className="pc-elev-s">想得深 · 辩论与心智模型</div>
            </div>
            <span className="pc-key">4</span>
          </button>

          <button type="button" className="pc-elev is-secondary" onClick={() => navigate('/tasks')}>
            <div>
              <div className="pc-elev-t">内容生产 · 蓝军评审</div>
              <div className="pc-elev-s">
                写得出 · {activeTasksCount > 0 ? `${activeTasksCount} 进行中` : `共 ${totalTasksCount} 项`}
              </div>
            </div>
            <span className="pc-key">5</span>
          </button>

          <button
            type="button"
            className="pc-shield"
            onClick={() => navigate('/settings/workspaces')}
            title="查看工作区与多租户隔离设置"
          >
            <span className="pc-shield-left">
              <span className="pc-shield-dot" />
              <span>RLS 租户隔离 · {workspaceName || '私密工作区'}</span>
            </span>
            <span className="pc-shield-right">外发门禁 ↗</span>
          </button>
        </aside>
      </div>

      {/* 底部极简索引 */}
      <footer className="pc-directory">
        {DIRECTORY_GROUPS.map((g) => (
          <div key={g.title}>
            <div className="pc-dir-title">{g.title}</div>
            <div className="pc-dir-links">
              {g.links.map((lk) => (
                <button key={lk.to} type="button" className="pc-dir-link" onClick={() => navigate(lk.to)}>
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
