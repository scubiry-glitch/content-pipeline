import { expect, it } from 'vitest';
import { meetingAdmin, meetingNav } from '../../apps/meeting/navigation';
import { knowledgeAdmin, knowledgeNav } from '../../apps/knowledge/navigation';
import { DIRECTORY_GROUPS, PORTAL_SHORTCUTS, portalLedger } from './portalShared';
import { portalCommands } from './PortalCommandPalette';

it('首页快捷键、知识库目录和 Wiki 是独立且可直达的入口', () => {
  expect(PORTAL_SHORTCUTS['3']).toBe('/kb');
  expect(portalLedger).toBe('/meeting/axes/people?tab=commitments');
  const links = DIRECTORY_GROUPS.flatMap(group => group.links.map(link => link.to));
  expect(links).toContain('/kb');
  expect(links).toContain('/content-library/wiki');
});

it('快捷导航覆盖知识库与会议二级入口且不重复相同路径', () => {
  const paths = portalCommands.map(item => item.path);
  const entries = [
    ...meetingNav.flatMap(item => item.children ?? [item]), ...meetingAdmin,
    ...knowledgeNav, ...knowledgeAdmin, { to: '/content-library/wiki' },
  ];
  for (const item of entries) expect(paths.filter(path => path === item.to)).toHaveLength(1);
  expect(portalCommands.some(item => item.label.includes('三轴'))).toBe(false);
  expect(paths).not.toContain('/meeting/axes/projects');
});
