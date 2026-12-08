import React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { EnqueueRunButton } from '../src/apps/ceo/shared/EnqueueRunButton';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
it('长任务仅在真实终态解锁，待补资料保留原因', async () => {
  vi.useFakeTimers();
  const listeners: Record<string, (ev: {data:string}) => void> = {};
  vi.stubGlobal('EventSource', class { addEventListener(name: string, fn: typeof listeners[string]) { listeners[name] = fn; } close() {} });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok:true, runId:'r' }))));
  const onCompleted = vi.fn();
  let tree!: ReturnType<typeof create>;
  act(() => { tree = create(<EnqueueRunButton axis="tower-delay-shape" label="诊断" productName="诊断" onCompleted={onCompleted} />); });
  const button = () => tree.root.findByType('button');
  await act(async () => { await button().props.onClick(); });
  act(() => { vi.advanceTimersByTime(90000); });
  expect(button().props.disabled).toBe(true);
  act(() => listeners.progress({data:JSON.stringify({ id:'r', state:'succeeded', metadata:{ceoResult:{skipped:true, reason:'missing_inputs',message:'承诺账本为空'}} })}));
  expect(button().props.disabled).toBe(false);
  expect(onCompleted).not.toHaveBeenCalled();
  expect(JSON.stringify(tree.toJSON())).toContain('承诺账本为空');
  act(() => tree.unmount());
});
