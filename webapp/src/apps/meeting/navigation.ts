import { axisPeopleLink, axisProjectsLink, axisKnowledgeLink, scopeTopicsLink } from '../../shared/appLinks';

export const meetingLedger = [
  { id: 'commitments', label: '承诺与兑现', icon: 'check' as const, sub: '按负责人查看承诺与进展', to: axisPeopleLink('commitments') },
  { id: 'provenance', label: '决策溯源', icon: 'git' as const, sub: '查看决策依据与变化', to: axisProjectsLink('provenance') },
  { id: 'assumptions', label: '假设清单', icon: 'layers' as const, sub: '查看决策背后的假设', to: axisProjectsLink('assumptions') },
  { id: 'questions', label: '未决问题', icon: 'search' as const, sub: '追踪仍未解决的问题', to: axisProjectsLink('questions') },
  { id: 'risks', label: '风险', icon: 'bolt' as const, sub: '查看风险与跟进行动', to: axisProjectsLink('risks') },
];
export const meetingAnalysis = [
  { label: '议题脉络', to: scopeTopicsLink() },
  { label: '人物', to: axisPeopleLink('trajectory') },
  { label: '项目', to: axisProjectsLink('responsibility') },
  { label: '判断', to: axisKnowledgeLink('cognition') },
  { label: '跨会演变', to: '/meeting/longitudinal' },
];
export const meetingReview = [
  { label: '关系', to: '/meeting/review/relations' },
  { label: '实体合并', to: '/meeting/review/merges' },
  { label: '人名认领', to: '/meeting/review/unresolved' },
  { label: '人物去重', to: '/meeting/review/people-dedupe' },
];
export const meetingAdmin = [
  { label: '花名册', to: '/meeting/people-roster' },
  { label: '分组人物管理', to: axisPeopleLink('manage') },
  { label: '生成中心', to: '/meeting/generation-center' },
  { label: '采集来源', to: '/meeting-note-sources' },
];

export const meetingNav = [
  { label: '今天', to: '/meeting/today' },
  { label: '会议库', to: '/meeting/library' },
  { label: '执行账本', to: meetingLedger[0].to, children: meetingLedger },
  { label: '跨会分析', to: meetingAnalysis[0].to, children: meetingAnalysis },
  { label: '待复核', to: meetingReview[0].to, children: meetingReview },
];

export function meetingSection(path: string, search: string): string {
  const tab = new URLSearchParams(search).get('tab');
  if (path === '/meeting/axes/people') {
    if (tab === 'manage') return '管理';
    return !tab || tab === 'commitments' ? '执行账本' : '跨会分析';
  }
  if (path === '/meeting/axes/projects') return tab === 'responsibility' || tab === 'stakeholders' ? '跨会分析' : '执行账本';
  if (/^\/meeting\/(scopes|axes\/|longitudinal)/.test(path)) return '跨会分析';
  if (path.startsWith('/meeting/review/')) return '待复核';
  if (path === '/meeting/new') return '新建会议';
  return meetingNav.find(item => item.to === path)?.label ?? '管理';
}

export function meetingDestination(to: string, scopeId?: string) {
  if (!scopeId || !/^\/meeting\/(scopes|axes\/|longitudinal)/.test(to)) return to;
  return to + (to.includes('?') ? '&' : '?') + 'scopeId=' + encodeURIComponent(scopeId);
}
