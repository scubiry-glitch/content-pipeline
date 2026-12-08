import React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, it, expect, vi } from 'vitest';
import { InfographicPanel } from '../src/apps/knowledge/InfographicPanel';
let root: ReturnType<typeof create>;
afterEach(() => {
  if (root) act(() => root.unmount());
  vi.unstubAllGlobals();
});
it('先展示待发证据，商密逐次确认，换选清除旧许可与图片；切工作区后忽略晚到响应', async () => {
  const bodies: any[] = [];
  let release = () => {};
  const members = [
    { id: 'same', kind: 'document', title: '公开附件' },
    { id: 'same', kind: 'meeting_question', title: '待议问题' },
  ] as any;
  const view = (ws: string) => (
    <InfographicPanel ctx={{ workspaceId: ws, scopeId: 's' }} lineKey="line" members={members} />
  );
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    const u = new URL(url, 'http://local'),
      b = JSON.parse(String(opts.body));
    bodies.push(b);
    expect(u.pathname).toBe('/api/v1/knowledge/storylines/line/infographic');
    expect(u.searchParams.get('scopeId')).toBe('s');
    expect(opts.method).toBe('POST');
    if (bodies.length === 3) await new Promise<void>((r) => (release = r));
    return b.confirmation || bodies.length === 3
      ? new Response(JSON.stringify({ status: 'generated', image: { data: 'cG5n', mimeType: 'image/png' } }))
      : new Response(
          JSON.stringify({
            status: 'blocked',
            destination: '示例出图端',
            gate: {
              auditId: 'proof',
              highestConfidentiality: 'secret',
              secretItemIds: ['meeting_question:same'],
              reason: '需人工确认',
            },
          }),
          { status: 403 },
        );
  });
  await act(async () => {
    root = create(view('w'));
  });
  expect(bodies).toHaveLength(0);
  const by = (s: string) => root.root.findByProps({ 'aria-label': s });
  const screen = () => JSON.stringify(root.toJSON());
  await act(async () => by('生成信息图').props.onClick());
  expect(screen()).toContain('示例出图端');
  expect(bodies[0].members).toHaveLength(2);
  expect(by('确认本次出图').props.disabled).toBe(true);
  act(() => by('确认理由').props.onChange({ target: { value: '已核对两项材料' } }));
  await act(async () => by('确认本次出图').props.onClick());
  expect(bodies[1].confirmation).toEqual({ auditId: 'proof', reason: '已核对两项材料' });
  expect(by('下载信息图').props.href).toBe('data:image/png;base64,cG5n');
  act(() => by('选用待议问题').props.onChange());
  expect(root.root.findAllByType('img')).toHaveLength(0);
  act(() => {
    void by('生成信息图').props.onClick();
  });
  expect(bodies[2]).toEqual({ members: [{ kind: 'document', id: 'same' }] });
  await act(async () => root.update(view('other')));
  await act(async () => release());
  expect(root.root.findAllByType('img')).toHaveLength(0);
});
