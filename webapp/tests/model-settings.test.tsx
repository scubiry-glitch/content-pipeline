import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ModelSettings } from '../src/pages/settings/ModelSettings';

const api = vi.hoisted(() => ({ getConfig: vi.fn(), updateConfig: vi.fn(), testProvider: vi.fn() }));
vi.mock('../src/api/client', () => ({ llmConfigApi: api }));

const config = {
  env: { DEFAULT_LLM_MODEL: 'default-model' },
  providers: { kimi: { models: ['kimi-a', 'kimi-b'] }, openai: { models: ['gpt'] } },
  routingRules: [
    { taskType: 'writing', priority: 'quality', preferredProvider: 'kimi', fallbackProvider: 'openai' },
    { taskType: 'analysis', priority: 'speed', preferredProvider: 'openai' },
  ],
};
const ok = { status: 'success', data: { updatedRules: 1 } };
let root: ReactTestRenderer | undefined;
beforeEach(() => {
  api.getConfig.mockReset().mockResolvedValue(config);
  api.updateConfig.mockReset().mockResolvedValue(ok);
  api.testProvider.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});

async function render() {
  await act(async () => { root = create(<ModelSettings />); });
}
const text = () => JSON.stringify(root!.toJSON());
const select = (label: string) => root!.root.findByProps({ 'aria-label': label });
const change = async (label: string, value: string) => act(async () => select(label).props.onChange({ target: { value } }));
const button = (name: string) => root!.root.find(n => n.type === 'button' &&
  (n.children.includes(name) || n.props['aria-label'] === name));
const click = async (name: string) => act(async () => { await button(name).props.onClick(); });

it('只在挂载时读取，展示默认模型、已注册服务和路由，不预先测试或写入', async () => {
  expect(api.getConfig).not.toHaveBeenCalled();
  await render();
  expect(api.getConfig).toHaveBeenCalledTimes(1);
  expect(text()).toContain('default-model');
  expect(text()).toContain('kimi-a');
  expect(text()).toContain('未测试');
  expect(text()).toContain('质量优先');
  expect(text()).toContain('重启');
  expect(button('保存更改').props.disabled).toBe(true);
  expect(button('撤销').props.disabled).toBe(true);
  expect(api.testProvider).not.toHaveBeenCalled();
  expect(api.updateConfig).not.toHaveBeenCalled();
});

it('读取失败隐藏内部错误，可重试；空配置使用服务端默认值并说明空状态', async () => {
  api.getConfig.mockRejectedValueOnce(Error('private-error')).mockResolvedValueOnce({
    env: { DEFAULT_LLM_MODEL: '' }, providers: {}, routingRules: [],
  });
  await render();
  expect(text()).toContain('读取失败');
  expect(text()).not.toContain('private-error');
  await click('重试');
  expect(api.getConfig).toHaveBeenCalledTimes(2);
  expect(text()).toContain('kimi-for-coding');
  expect(text()).toContain('暂无已注册');
  expect(text()).toContain('暂无任务路由');
});

it('连通测试逐次明确确认内容和费用，取消不调用，失败不泄露错误，重试后展示模型与耗时', async () => {
  api.testProvider
    .mockResolvedValueOnce({ provider: 'kimi', success: false, error: 'private-error' })
    .mockResolvedValueOnce({ provider: 'kimi', success: true, model: 'kimi-b', latencyMs: 245 });
  await render();
  await click('测试 Kimi 连通性');
  expect(text()).toContain('1+1');
  expect(text()).toContain('费用');
  await click('取消');
  expect(api.testProvider).not.toHaveBeenCalled();
  await click('测试 Kimi 连通性');
  await click('确认测试');
  expect(api.testProvider).toHaveBeenCalledTimes(1);
  expect(api.testProvider).toHaveBeenCalledWith('kimi', expect.stringContaining('1+1'));
  expect(text()).toContain('测试失败');
  expect(text()).not.toContain('private-error');
  await click('测试 Kimi 连通性');
  expect(api.testProvider).toHaveBeenCalledTimes(1);
  await click('确认测试');
  expect(text()).toContain('已连通');
  expect(text()).toContain('kimi-b');
  expect(text()).toContain('245 ms');
  expect(api.updateConfig).not.toHaveBeenCalled();
});

it('禁止重复主备，更换主服务撞上备用时清空备用；撤销复原，保存只提交改动行并更新基线', async () => {
  await render();
  const primary = '正文写作的主服务', fallback = '正文写作的备用服务';
  expect(select(fallback).findAllByType('option').some(o => o.props.value === 'kimi' && !o.props.disabled)).toBe(false);
  await change(primary, 'openai');
  expect(select(fallback).props.value).toBe('');
  expect(text()).toContain('待保存');
  expect(root!.root.findByProps({ 'data-dirty': 'true' })).toBeTruthy();
  await click('撤销');
  expect(select(primary).props.value).toBe('kimi');
  expect(select(fallback).props.value).toBe('openai');
  expect(api.updateConfig).not.toHaveBeenCalled();
  await change(primary, 'openai');
  await click('保存更改');
  expect(api.updateConfig).toHaveBeenCalledWith({ routingRules: [
    { taskType: 'writing', preferredProvider: 'openai', fallbackProvider: '', priority: 'quality' },
  ] });
  expect(text()).toContain('已保存');
  expect(button('保存更改').props.disabled).toBe(true);
  await change(fallback, 'kimi');
  await click('撤销');
  expect(select(fallback).props.value).toBe('');
});

it('保存中禁用修改；写入失败、回执不完整都保留草稿且不假报成功', async () => {
  let finish!: (v: unknown) => void;
  api.updateConfig.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(Error('private-error'));
  await render();
  await change('数据分析的备用服务', 'kimi');
  await act(async () => { void button('保存更改').props.onClick(); });
  expect(select('数据分析的主服务').props.disabled).toBe(true);
  expect(button('撤销').props.disabled).toBe(true);
  await act(async () => { finish({ status: 'success', data: { updatedRules: 0 } }); });
  expect(text()).not.toContain('已保存');
  expect(text()).toContain('未确认');
  await click('保存更改');
  expect(text()).toContain('保存失败');
  expect(text()).not.toContain('private-error');
  expect(select('数据分析的备用服务').props.value).toBe('kimi');
  await click('保存更改');
  expect(text()).toContain('已保存');
});

it('原规则的服务未注册时保留真实选中项，其他任务仍可单独保存', async () => {
  api.getConfig.mockResolvedValueOnce({ ...config, routingRules: [
    { taskType: 'new-task', priority: 'cost', preferredProvider: 'retired' }, ...config.routingRules,
  ] });
  await render();
  expect(select('new-task的主服务').props.value).toBe('retired');
  expect(text()).toContain('未注册');
  await change('正文写作的备用服务', '');
  await click('保存更改');
  expect(api.updateConfig.mock.calls[0][0].routingRules).toHaveLength(1);
  expect(api.updateConfig.mock.calls[0][0].routingRules[0].taskType).toBe('writing');
});

it('服务端已有重复主备时提示修复，禁用重复选项，清空时向服务端显式提交空字符串', async () => {
  api.getConfig.mockResolvedValueOnce({ ...config, routingRules: [
    { ...config.routingRules[0], preferredProvider: 'openai', fallbackProvider: 'openai' },
  ] });
  await render();
  expect(text()).toContain('主服务与备用服务重复');
  expect(select('正文写作的备用服务').findAllByType('option').some(o => o.props.value === 'openai' && !o.props.disabled)).toBe(false);
  await change('正文写作的备用服务', '');
  await click('保存更改');
  expect(api.updateConfig.mock.calls[0][0].routingRules[0].fallbackProvider).toBe('');
  expect(text()).not.toContain('主服务与备用服务重复');
});

it('连通测试进行中只禁用当前服务，异常结束后仍须确认才能再次请求', async () => {
  let fail!: () => void;
  api.testProvider.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  await render();
  await click('测试 Kimi 连通性');
  await act(async () => { void button('确认测试').props.onClick(); });
  expect(button('测试 Kimi 连通性').props.disabled).toBe(true);
  expect(button('测试 OpenAI 连通性').props.disabled).toBe(false);
  await act(async () => { fail(); });
  expect(text()).toContain('测试失败');
  await click('测试 Kimi 连通性');
  expect(api.testProvider).toHaveBeenCalledTimes(1);
});
