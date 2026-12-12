import { createRoutesFromElements, matchRoutes } from 'react-router-dom';
import { expect, it } from 'vitest';
import { meetingRoutes, publicMeetingRoutes } from '../src/apps/meeting/routes';
import { knowledgeRoutes } from '../src/apps/knowledge/routes';
import { meetingNav, meetingAdmin } from '../src/apps/meeting/navigation';
import { knowledgeNav, knowledgeAdmin } from '../src/apps/knowledge/navigation';

const meeting = createRoutesFromElements(meetingRoutes);
const knowledge = createRoutesFromElements(knowledgeRoutes);
const share = createRoutesFromElements(publicMeetingRoutes);

it('日常和管理入口均有专用页面，不会被单场详情吞掉', () => {
  for (const item of [...meetingNav, ...meetingNav.flatMap(i => i.children ?? []), ...meetingAdmin]) {
    if (item.to === '/meeting-note-sources') continue;
    const matches = matchRoutes(meeting, item.to);
    expect(matches?.[0]?.route.path, item.to).toBe('/meeting');
    expect(matches?.at(-1)?.route.element, item.to).toBeTruthy();
  }
  for (const item of [...knowledgeNav, ...knowledgeAdmin]) {
    expect(matchRoutes(knowledge, item.to)?.at(-1)?.route.element, item.to).toBeTruthy();
  }
});

it('分享路由保持独立，公开核对链接只回到只读分析', () => {
  expect(matchRoutes(share, '/meeting/today')).toBeNull();
  expect(matchRoutes(share, '/meeting/review/relations')).toBeNull();
  expect(matchRoutes(share, '/meeting/abc/c')).toBeNull();
  const redirect = matchRoutes(share, '/meeting/shared/token/detail/c')?.at(-1)?.route.element;
  expect(redirect).toMatchObject({ props: { to: '../b', replace: true } });
  expect(matchRoutes(meeting, '/meeting/open/abc')?.[0].route.path).toBe('/meeting/open/:id');
});
it.each(['/knowledge/storylines', '/kb/kb-ingest', '/kb/matrix', '/kb/story-topic-routes', '/kb/scheduler-runs', '/kb/ingest-board'])('%s 仍可抵达兼容跳转页', path => {
  expect(matchRoutes(knowledge, path)?.at(-1)?.route.element).toBeTruthy();
});
