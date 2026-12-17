import { axisPeopleLink, axisProjectsLink, axisKnowledgeLink, scopeTopicsLink } from '../../shared/appLinks';
import { PEOPLE_TABS, PROJECTS_TABS, KNOWLEDGE_TABS, EVOLUTION_TABS, type AxisTab } from './axisTabs';

export const meetingReview = [
  { label: '关系', to: '/meeting/review/relations' },
  { label: '实体合并', to: '/meeting/review/merges' },
  { label: '人名认领', to: '/meeting/review/unresolved' },
  { label: '人物去重', to: '/meeting/review/people-dedupe' },
];
export const meetingAdmin = [
  { label: '生成中心', to: '/meeting/generation-center' },
  { label: '花名册', to: '/meeting/people-roster' },
  { label: '主体履历', to: '/meeting/subjects' },
  { label: '分组人物管理', to: axisPeopleLink('manage') },
  { label: '采集来源', to: '/meeting-note-sources' },
];

export function evolutionLink(id: string) {
  if (id === 'topics') return scopeTopicsLink();
  return id === 'drift' ? '/meeting/longitudinal' : '/meeting/longitudinal?tab=' + id;
}

function axisSection(id: 'people' | 'projects' | 'knowledge' | 'evolution', label: string,
  tabs: AxisTab[], link: (tab: string) => string) {
  const children = tabs.filter(tab => tab.id !== 'manage').map(tab => ({ label: tab.label, to: link(tab.id) }));
  return { id, label, to: children[0].to, children };
}

type NavItem = {
  id: 'today' | 'library' | 'people' | 'projects' | 'knowledge' | 'evolution' | 'review';
  label: string;
  to: string;
  children?: { label: string; to: string }[];
};

export const meetingNav: NavItem[] = [
  { id: 'today', label: '今天', to: '/meeting/today' },
  { id: 'library', label: '会议库', to: '/meeting/library' },
  axisSection('people', '人物轴', PEOPLE_TABS, axisPeopleLink),
  axisSection('projects', '项目轴', PROJECTS_TABS, axisProjectsLink),
  axisSection('knowledge', '知识轴', KNOWLEDGE_TABS, axisKnowledgeLink),
  axisSection('evolution', '跨会演变', EVOLUTION_TABS, evolutionLink),
  { id: 'review', label: '待复核', to: meetingReview[0].to, children: meetingReview },
];

export function meetingSection(path: string, search: string): string {
  const tab = new URLSearchParams(search).get('tab');
  if (path === '/meeting/axes/people' && tab === 'manage') return '管理';
  if (path.startsWith('/meeting/people/')) return '人物轴';
  if (path === '/meeting/axes/projects' && tab === 'assumptions') return '知识轴';
  if (path.startsWith('/meeting/axes/meta')) return '跨会演变';
  if (path.startsWith('/meeting/review/')) return '待复核';
  if (path === '/meeting/new') return '新建会议';
  return meetingNav.find(item => item.to.split('?')[0] === path
    || item.children?.some(child => child.to.split('?')[0] === path))?.label ?? '管理';
}

export function meetingDestination(to: string, scopeId?: string) {
  if (!scopeId || !/^\/meeting\/(scopes|axes\/|longitudinal)/.test(to)) return to;
  return to + (to.includes('?') ? '&' : '?') + 'scopeId=' + encodeURIComponent(scopeId);
}
