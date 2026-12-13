import {
  BookOpen, CalendarDays, ChartNoAxesCombined, Clock3, FileSearch, Files, Flame,
  GitCompare, MessagesSquare, Network, Rss, TrendingUp, Users,
} from 'lucide-react';
import type { WorkspaceLink } from '../shared/WorkspaceLinks';

export const brainLinks: Record<string, WorkspaceLink[]> = {
  'expert-library': [
    { title: '专家全景图', description: '查看专家的关注领域和互补关系。', icon: Users, to: '/expert-panorama' },
    { title: '专家辩论', description: '对比不同专家对同一议题的判断。', icon: MessagesSquare, to: '/expert-debate' },
    { title: '心智模型', description: '查找专家常用的思考方法。', icon: Network, to: '/mental-models' },
    { title: '专家调度', description: '安排讨论，查看邀请和回复。', icon: CalendarDays, to: '/expert-scheduling' },
  ],
  'content-library': [
    { title: '事实与实体', description: '查找人物、项目和概念的相关事实。', icon: FileSearch, to: '/content-library/facts' },
    { title: '综合与共识', description: '汇总多个来源的观点，查看共同结论。', icon: BookOpen, to: '/content-library/synthesis' },
    { title: '争议监控', description: '对照互相矛盾的说法，核实原始出处。', icon: GitCompare, to: '/content-library/contradictions' },
    { title: '保鲜度', description: '查看可能已经过时的资料。', icon: Clock3, to: '/content-library/freshness' },
  ],
  assets: [
    { title: '研报库', description: '查找已生成的研报和历史版本。', icon: Files, to: '/assets/reports' },
    { title: '热门素材', description: '按热度浏览可复用的素材。', icon: TrendingUp, to: '/assets/popular' },
    { title: 'RSS 订阅', description: '管理信息来源，查看订阅更新。', icon: Rss, to: '/assets/rss' },
  ],
  'hot-topics': [
    { title: '热点列表', description: '按主题查找近期受到关注的议题。', icon: Flame, to: '/hot-topics' },
    { title: '洞察分析', description: '查看议题报告和专家观点。', icon: ChartNoAxesCombined, to: '/hot-topics/insights' },
  ],
};
