import { expect, it } from 'vitest';
import { meetingAdmin, meetingNav } from '../../apps/meeting/navigation';
import { knowledgeAdmin, knowledgeNav } from '../../apps/knowledge/navigation';
import { DIRECTORY_GROUPS, PORTAL_SHORTCUTS, portalCommitments } from './portalShared';
import { portalCommands } from './PortalCommandPalette';

it('首页快捷键、知识库目录和 Wiki 是独立且可直达的入口', () => {
  expect(PORTAL_SHORTCUTS['3']).toBe('/kb');
  expect(portalCommitments()).toBe('/meeting/axes/people?tab=commitments');
  const links = DIRECTORY_GROUPS.flatMap(group => group.links.map(link => link.to));
  expect(links).toContain('/kb');
  expect(links).toContain('/content-library/wiki');
});

it('快捷导航能直达原首页 /v2，且只收录一次', () => {
  expect(portalCommands.filter(item => item.path === '/v2')).toHaveLength(1);
});

it('快捷导航覆盖知识库与会议二级入口且不重复相同路径', () => {
  const paths = portalCommands.map(item => item.path);
  const entries = [
    ...meetingNav.flatMap(item => item.children ?? [item]), ...meetingAdmin,
    ...knowledgeNav, ...knowledgeAdmin, { to: '/content-library/wiki' },
  ];
  for (const item of entries) expect(paths.filter(path => path === item.to)).toHaveLength(1);
  expect(portalCommands.some(item => item.group.includes('执行账本'))).toBe(false);
  expect(paths).not.toContain('/meeting/axes/projects');
});

it('中枢可按轴名找到全部承诺、决策和判断，旧账本关键词仍指向承诺', () => {
  for (const [group, route] of [
    ['人物轴', '/meeting/axes/people?tab=commitments'],
    ['项目轴', '/meeting/axes/projects?tab=provenance'],
    ['知识轴', '/meeting/axes/knowledge?tab=cognition'],
    ['跨会演变', '/meeting/scopes?tab=topics'],
  ]) {
    expect(portalCommands.find(item => item.path === route)?.group).toContain(group);
  }
  expect(portalCommands.find(item => item.keywords?.includes('执行账本'))?.path).toBe(portalCommitments());
  expect(portalCommands.filter(item => item.path === '/meeting/today?followUp=due')).toHaveLength(1);
});
