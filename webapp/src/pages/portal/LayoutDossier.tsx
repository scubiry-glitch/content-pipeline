// 中枢默认布局。今日简报与常用入口共享同一份工作区数据。
import { ArrowUpRight, BookOpen, Compass, ListChecks, Mic, Plus, Users } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import './layout-dossier.css';
import {
  CEO_PRISM_ROOMS,
  DIRECTORY_GROUPS,
  fmtCount,
  isRoomDirty,
  PORTAL_SHORTCUTS,
  portalCommitments,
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
  briefing, activeTasksCount, totalTasksCount, displayName, greeting, dateStampCn,
}: PortalLayoutProps) {
  const navigate = useNavigate();
  const due = briefing.commitmentsDueThisWeek ?? 0;
  const pending = briefing.commitmentsTotal;
  const dirty = briefing.ceoDirtyItems.length;
  const relations = (briefing.proposedRelations.length ? briefing.proposedRelations : briefing.activeRelations).slice(0, 2);
  const recent = briefing.recentMeetings;
  const followUp = due > 0 ? `${due} 项承诺本周到期`
    : pending == null ? '查看全部承诺' : pending > 0 ? `${pending} 项承诺待跟进` : '暂无待跟进的承诺';
  const metrics = [
    ['待解决问题', briefing.openQuestionsTotal],
    ['长期未决', briefing.longUnresolvedQuestions],
    ['本周新增判断', briefing.newJudgmentsTotal],
  ] as const;

  return (
    <div className="pd-wrap portal-reveal">
      <div className="pd-masthead">
        <div>
          <div className="pd-date">{dateStampCn}</div>
          <h1>{greeting}{displayName && `，${displayName}`}</h1>
        </div>
        <dl className="pd-metrics">
          {metrics.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{fmtCount(value)}</dd></div>
          ))}
        </dl>
      </div>
      <div className="pd-grid">
        <section aria-label="今日简报">
          <div className="pd-sec-head">
            <h2>今日简报</h2>
            <button type="button" onClick={() => navigate('/meeting/today')}>查看今天 <ArrowUpRight size={14} /></button>
          </div>
          <div className="pd-brief" aria-busy={briefing.loading}>
            <button type="button" className="pd-brief-item" onClick={() => navigate(portalCommitments(due))}>
              <span className="pd-tag" data-urgent={due > 0}>承诺跟进</span>
              <strong>{briefing.loading ? '正在读取承诺…' : followUp}</strong>
              <span className="pd-caption">查看负责人、截止时间和来源会议</span>
            </button>
            {relations.length ? relations.map(rel => (
              <button type="button" key={rel.id} className="pd-brief-item" onClick={() =>
                navigate(rel.status === 'proposed' ? '/meeting/review/relations'
                  : rel.meetingId ? `/meeting/${rel.meetingId}/a` : '/meeting/longitudinal')}>
                <span className="pd-tag">{rel.status === 'proposed' ? '待复核' : '跨会议关联'} · {rel.relLabel}</span>
                <strong>{rel.srcTypeLabel}「{rel.srcText}」{rel.relLabel}了{rel.dstTypeLabel}「{rel.dstText}」</strong>
                <span className="pd-caption">
                  {rel.meetingDate} {rel.meetingTitle} {rel.turn != null && ` · 原话 #${rel.turn}`} {rel.quote && `“${rel.quote}”`}
                </span>
              </button>
            )) : (
              <button type="button" className="pd-brief-item" onClick={() => navigate('/meeting/review/relations')}>
                <span className="pd-tag">跨会议关联</span>
                <strong>{briefing.loading ? '正在读取关联…' : briefing.relationsAvailable ? '暂无待复核的关联' : '查看关联复核队列'}</strong>
              </button>
            )}
            <div className="pd-planning">
              <button type="button" className="pd-brief-item" onClick={() => navigate('/ceo/internal/ceo/compass')}>
                <span className="pd-tag">本周规划</span>
                <strong>{dirty > 0 ? `${dirty} 条新信号待查看` : '查看本周重点'}</strong>
              </button>
              <div className="pd-rooms">
                {CEO_PRISM_ROOMS.map(room => (
                  <button key={room.key} type="button" onClick={() => navigate(room.to)}>
                    {room.label}{isRoomDirty(briefing.ceoDirtyRooms, room.key) && <small>新</small>}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {recent.length > 0 && (
            <section className="pd-recent">
              <h2>最近会议</h2>
              {recent.slice(0, 3).map(m => (
                <button key={m.id} type="button" onClick={() => navigate(`/meeting/${m.id}/a`)}>
                  <time>{m.date}</time><span>{m.title}</span><ArrowUpRight size={15} />
                </button>
              ))}
            </section>
          )}
        </section>
        <aside className="pd-wing">
          <div className="pd-sec-head">
            <h2>常用入口</h2>
            <button type="button" onClick={() => navigate('/ceo/internal/ceo/panorama')}>全景画板 <ArrowUpRight size={14} /></button>
          </div>
          <div className="pd-links">
            <button type="button" className="pd-room" onClick={() => navigate('/meeting/today')}>
              <Mic /><span>会议纪要</span><small>{fmtCount(briefing.meetingsTotal)} 场</small>
            </button>
            <button type="button" className="pd-room" onClick={() => navigate(portalCommitments())}>
              <ListChecks /><span>人物轴 · 全部承诺</span><small>{pending == null ? '查看' : `${pending} 待跟进`}</small>
            </button>
            <button type="button" className="pd-room" onClick={() => navigate(PORTAL_SHORTCUTS['2'])}>
              <Compass /><span>决策驾驶舱</span><small>{dirty ? `${dirty} 项更新` : '六棱镜'}</small>
            </button>
          </div>
          <button type="button" className="pd-create" onClick={() => navigate('/meeting/new')}><Plus size={16} />新建会议</button>
          <div className="pd-links">
            <button type="button" className="pd-room" onClick={() => navigate(PORTAL_SHORTCUTS['3'])}>
              <BookOpen /><span>知识库</span><small>{fmtCount(briefing.factsTotal)} 事实 · {fmtCount(briefing.entitiesTotal)} 实体</small>
            </button>
            <button type="button" className="pd-room" onClick={() => navigate(PORTAL_SHORTCUTS['4'])}>
              <Users /><span>专家库</span><small>对话与辩论</small>
            </button>
          </div>
          <button type="button" className="pd-tasks" onClick={() => navigate(PORTAL_SHORTCUTS['5'])}>
            <span>任务中心</span><small>{activeTasksCount > 0 ? `${activeTasksCount} 进行中` : `共 ${totalTasksCount} 项`}</small>
          </button>
        </aside>
      </div>
      <footer className="pd-directory">
        {DIRECTORY_GROUPS.map(group => (
          <div key={group.title}>
            <h3>{group.title}</h3>
            <div>
              {group.links.map(link => (
                <button key={link.to} type="button" onClick={() => navigate(link.to)}>{link.label}</button>
              ))}
            </div>
          </div>
        ))}
      </footer>
    </div>
  );
}
