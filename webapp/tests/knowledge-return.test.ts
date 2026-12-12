import { expect, it } from 'vitest';
import { knowledgeReturn, withKnowledgeReturn } from '../src/shared/knowledgeReturn';

it('安全保留 KB 返回页的筛选、中文、空格与特殊字符', () => {
  const from = '/kb/storylines?line=路线%2B1&q=A%26B&tab=evidence';
  const href = withKnowledgeReturn('/kb/nodes/n?kind=document', from);
  const params = new URL(href, 'http://local').searchParams;
  expect(params.get('kind')).toBe('document');
  expect(knowledgeReturn(params)).toEqual({ to: from, label: '故事线' });
  expect(knowledgeReturn(new URLSearchParams({ returnTo: '/kb/graph?diag=dirty' }))?.label).toBe('知识图谱');
});
it.each(['', '//example.test', 'https://example.test/kb', '/kb/../meeting', '/kb/unknown', '/kb/storylines/../../admin', '/kb/graph\\anything'])(
  '不允许未知或外部返回地址 %s',
  (returnTo) => expect(knowledgeReturn(new URLSearchParams({ returnTo }))).toBeNull(),
);

it('会议可以安全返回节点，再返回故事线原页签，完整保留两层筛选', () => {
  const from = '/kb/storylines?line=abc&tab=evidence&q=A%2BB';
  const node = withKnowledgeReturn('/kb/nodes/id%2Ftwo?kind=meeting_signal&scopeId=s', from);
  const meeting = withKnowledgeReturn('/meeting/m/a', node);
  const previous = knowledgeReturn(new URL(meeting, 'http://local').searchParams);
  expect(previous).toEqual({ to: node, label: '证据详情' });
  expect(knowledgeReturn(new URL(previous!.to, 'http://local').searchParams)?.to).toBe(from);
});
it.each(['/kb/nodes/%2E%2E', '/kb/nodes/..', '/kb/nodes/%2e', '/kb/nodes/../../admin', '/kb/nodes/invalid\\path'])(
  '不接受未规范化的证据路径 %s',
  (returnTo) => expect(knowledgeReturn(new URLSearchParams({ returnTo }))).toBeNull(),
);
