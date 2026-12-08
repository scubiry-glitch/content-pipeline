import React from 'react';
import { act, create } from 'react-test-renderer';
import { it, expect, vi } from 'vitest';
import { BoundPushSettingsPanel as DailyPushSettingsPanel } from '../src/apps/ceo/planning/BoundPushSettingsPanel';

it('读取脱敏设置，保存引用、本次目的地和商密确认各经相应入口，切区清空旧目的地', async () => {
  const sent: any[] = [],
    saved: any[] = [];
  vi.stubGlobal('fetch', async (input: string, opts: RequestInit) => {
    const u = new URL(input, 'http://local'),
      ws = u.searchParams.get('workspaceId');
    let data: any;
    if (opts.method === 'POST') {
      const body = JSON.parse(String(opts.body));
      sent.push(body);
      if (!body.humanConfirmed)
        return new Response(
          JSON.stringify({
            code: 'EGRESS_SECRET_CONFIRMATION_REQUIRED',
            message: '请确认',
            gate: { payloadHash: 'hash' },
          }),
          { status: 403 },
        );
      data = { delivered: true, gate: {} };
    } else {
      const config =
        opts.method === 'PUT' ? JSON.parse(String(opts.body)) : { overrideRef: null, defaultRef: 'regular' };
      if (opts.method === 'PUT') saved.push(config);
      data =
        ws === 'home'
          ? {
              canEdit: true,
              destinations: ['regular', 'team'],
              ...config,
              effective: { ref: 'regular', source: 'environment' },
            }
          : { destinations: [], effective: null, canEdit: false };
    }
    return new Response(JSON.stringify(data));
  });
  let root!: ReturnType<typeof create>;
  const render = (workspaceId: string) => (
    <DailyPushSettingsPanel workspaceId={workspaceId} scopeId="scope" useModelReport={true} />
  );
  try {
    await act(async () => {
      root = create(render('home'));
    });
    const button = (text: string) =>
      root.root.findAllByType('button').find((b) => b.children.join('') === text)!;
    await act(async () => root.root.findAllByType('select')[0].props.onChange({ target: { value: 'team' } }));
    await act(async () => button('保存推送设置').props.onClick());
    expect(saved).toEqual([{ overrideRef: 'team', defaultRef: 'regular' }]);
    await act(async () => root.root.findAllByType('select')[2].props.onChange({ target: { value: 'team' } }));
    await act(async () => button('立即推送日报').props.onClick());
    expect(sent[0]).toMatchObject({
      workspaceId: 'home',
      scopeId: 'scope',
      destinationRef: 'team',
      dryRun: false,
      expectedRef: 'team',
      humanConfirmed: false,
    });
    expect(button('确认发送').props.disabled).toBe(true);
    await act(async () => root.root.findByType('input').props.onChange({ target: { value: '抽样确认' } }));
    await act(async () => button('确认发送').props.onClick());
    expect(sent[1]).toMatchObject({
      confirmationHash: 'hash',
      humanConfirmed: true,
      confirmationReason: '抽样确认',
    });
    expect(JSON.stringify(root.toJSON())).toContain('已发送至 team');
    await act(async () => root.update(render('bank')));
    expect(button('立即推送日报').props.disabled).toBe(true);
    expect(JSON.stringify(root.toJSON())).not.toContain('team');
    expect(sent).toHaveLength(2);
  } finally {
    if (root) act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
