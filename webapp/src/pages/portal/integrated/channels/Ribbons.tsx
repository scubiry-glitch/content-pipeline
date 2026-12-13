import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import meetings from '../../../../shared/ink/meetings.svg';
import knowledge from '../../../../shared/ink/knowledge.svg';
import ceo from '../../../../shared/ink/ceo.svg';
import experts from '../../../../shared/ink/experts.svg';
import studio from '../../../../shared/ink/studio.svg';
import type { DeskFeed } from '../useDeskFeed';
import { channelPath, sections, type Section } from './sections';
import './ribbons.css';

export const emblems = { meetings, knowledge, ceo, experts, studio };

function Ribbon({ page, children, caption }: { page: Section; children: string; caption?: string }) {
  const title = sections[page].title;
  return <Link className="desk-ribbon" data-channel={page} to={channelPath(page)} aria-label={title + '频道首页'}>
    <img src={emblems[page]} alt="" />
    <div><small>{page === 'ceo' ? 'CEO 六室' : title}{caption && <span> · {caption}</span>}</small>
      <strong>{children}</strong>
    </div>
    <span>{page === 'ceo' && <span>经营全景</span>}<ArrowRight size={17} /></span>
  </Link>;
}

export function BusinessRibbon({ feed }: { feed: DeskFeed }) {
  const review = feed.plan?.weeklyReview;
  const project = review?.attentionSummary?.[0];
  const score = review?.commitmentScorecard;
  const headline = project ? project.projectName + '占本周投入的 ' + project.sharePct + '%，符合你的预期吗？'
    : score?.total ? '本周 ' + score.total + ' 项承诺，已兑现 ' + score.done + ' 项' + (score.slipped ? '，' + score.slipped + ' 项延期' : '')
    : '这一周，最重要的事分到了多少时间？';
  return <Ribbon page="ceo" caption={project ? '精力分配' : score?.total ? '承诺兑现' : '方向与规划'}>{headline}</Ribbon>;
}

export function ReadingRibbons({ feed }: { feed: DeskFeed }) {
  const overdue = feed.stats?.commitments?.overdue;
  const docs = feed.signals.filter(s=>s.source==='document').length;
  return <div className="desk-ribbon-pair">
    <Ribbon page="meetings" caption="会后跟进">{overdue ? overdue + ' 项逾期承诺待核对' : '翻一翻最近的会议纪要'}</Ribbon>
    <Ribbon page="knowledge" caption="资料与摘录">{docs ? '从近期 ' + docs + ' 份资料读起' : '沿着故事线找回原文'}</Ribbon>
  </div>;
}

export function CreationRibbons() {
  return <div className="desk-ribbon-pair">
    <Ribbon page="experts" caption="问策">为眼前的议题找一位顾问</Ribbon>
    <Ribbon page="studio" caption="写作">接着写，或从新选题开始</Ribbon>
  </div>;
}
