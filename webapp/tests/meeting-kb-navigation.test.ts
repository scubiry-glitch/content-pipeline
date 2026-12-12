import { it, expect } from 'vitest';
import { meetingNav, meetingSection, meetingDestination } from '../src/apps/meeting/navigation';
import { knowledgeNav, knowledgeSection, knowledgeDestination } from '../src/apps/knowledge/navigation';

it('常用入口按用户任务组织，设置和占位内容不抢占日常导航', () => {
  expect(meetingNav.map(i => i.label)).toEqual(['今天', '会议库', '人物轴', '项目轴', '知识轴', '跨会演变', '待复核']);
  expect(knowledgeNav.map(i => i.label)).toEqual(['总览', '故事线', '文档', '图谱', '分析', '研究产品']);
});
it.each([
  ['/meeting/axes/projects','?tab=questions','项目轴'],
  ['/meeting/axes/projects','?tab=responsibility','项目轴'],
  ['/meeting/axes/people','?tab=manage','管理'],
  ['/meeting/axes/people','','人物轴'],
  ['/meeting/axes/knowledge','?tab=consensus','知识轴'],
  ['/meeting/axes/knowledge','?tab=assumptions','知识轴'],
  ['/meeting/axes/projects','?tab=assumptions','知识轴'],
  ['/meeting/scopes','?tab=topics','跨会演变'],
  ['/meeting/longitudinal','?tab=tree','跨会演变'],
  ['/meeting/people/abcd','','人物轴'],
  ['/meeting/review/people-dedupe','','待复核'],
])('会议深链按任务高亮 %s %s', (path,q,label) => {
  expect(meetingSection(path, q)).toBe(label);
});
it('三轴以全库可读的内容为默认页，分组人物管理留在管理区', () => {
  const axes = meetingNav.slice(2, 5);
  expect(axes.map(item => item.to)).toEqual([
    '/meeting/axes/people?tab=commitments',
    '/meeting/axes/projects?tab=provenance',
    '/meeting/axes/knowledge?tab=cognition',
  ]);
  const links = axes.flatMap(item => item.children ?? []);
  expect(links.some(link => link.to.includes('tab=manage'))).toBe(false);
  expect(links.filter(link => link.to.includes('tab=assumptions')).map(x => x.to))
    .toEqual(['/meeting/axes/knowledge?tab=assumptions']);
  expect(links.map(x => x.to)).toContain('/meeting/axes/projects?tab=responsibility');
});
it('作用域只在同类分析页面之间传递', () => {
  expect(meetingDestination('/meeting/axes/projects?tab=risks', 'scope-1')).toBe('/meeting/axes/projects?tab=risks&scopeId=scope-1');
  expect(meetingDestination('/meeting/library', 'scope-1')).toBe('/meeting/library');
});
it.each([
  ['/knowledge/kb-ingest','/kb/ingest?section=details'],
  ['/knowledge/story-topic-routes','/kb/routes?tab=mounts'],
  ['/kb/scheduler-runs','/kb/runs?section=schedule'],
  ['/knowledge/storylines/a%2Fb','/kb/storylines/a%2Fb'],
  ['/kb/ingest-board','/kb/ingest?section=details'],
])('旧入口 %s 落在具体视图', (old,target) => {
  expect(knowledgeDestination(old,'','')).toBe(target);
});
it('矩阵深链保留选中项、视图及锚点', () => {
  const target = new URL(knowledgeDestination('/kb/matrix','?project=scope:p&capability=c&view=attention','#cell'), 'https://test');
  expect(target.pathname).toBe('/kb/pivot');
  expect(target.hash).toBe('#cell');
  expect(Object.fromEntries(target.searchParams)).toMatchObject({ preset:'capability-matrix', project:'scope:p', capability:'c', view:'custom' });
  expect(knowledgeSection(target.pathname)?.label).toBe('分析');
  expect(knowledgeSection('/kb/storylines/full/123')?.label).toBe('故事线');
});

it('旧壳和新壳共用日常入口，工具组不会混进管理页', async () => {
  const { mainNavItems } = await import('../src/config/navigation');
  expect(mainNavItems.find(i => i.to === '/kb')?.children?.map(i => i.to)).toEqual(knowledgeNav.map(i => i.to));
  expect(mainNavItems.find(i => i.to === '/meeting/today')?.children?.map(i => i.to)).toEqual(meetingNav.map(i => i.to));
  const tools = mainNavItems.find(i => i.to === '/content-library')?.children;
  expect(tools?.every(i => i.to.startsWith('/content-library/'))).toBe(true);
});
