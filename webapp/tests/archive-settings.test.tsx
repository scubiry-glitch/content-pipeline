import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ArchiveSettings, ArchiveSettingsView } from '../src/api/client';
import { ArchiveSettingsSection, holdsToText, textToHolds } from '../src/pages/ArchiveSettingsSection';

const sha = (c: string) => c.repeat(64);
const view: ArchiveSettingsView = {
  settings: {
    workspaces: { '98wiki': 'default', '99wiki': '99wiki' },
    secretReasons: ['商密', '薪酬'],
    autoPublish: { enabled: false, minSignalTier: 'low' },
    autoHoldMeetingFiles: true,
    holds: [{ sha256: sha('a'), note: '会议纪要' }],
    ingestIntervalMinutes: 30,
    enrichment: { enabled: false, dailyAt: '03:00', maxPerRun: 50 },
  },
  revision: 4, updatedBy: 'u1', updatedAt: '2026-12-10T06:00:00Z', history: [],
  workspaces: [{ slug: 'default', name: '默认' }, { slug: '99wiki', name: '99wiki' }],
};
const api = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }));
vi.mock('../src/api/client', () => ({ archiveSettingsApi: api }));

let root: ReactTestRenderer;
const render = async () => { await act(async () => { root = create(<ArchiveSettingsSection />); }); };
const field = (suffix: string) => root.root.findByProps({ id: 'archive-' + suffix });
const button = (label: string) => root.root.findAllByType('button').find(node => node.children.includes(label))!;
const click = (label: string) => act(async () => { await button(label).props.onClick(); });
const change = (suffix: string, value: string | boolean) => act(async () => {
  field(suffix).props.onChange({ target: { value, checked: value } });
});
const text = () => JSON.stringify(root.toJSON());

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockResolvedValue(view);
  api.save.mockImplementation(async (revision: number, settings: ArchiveSettings) =>
    ({ ...view, revision: revision + 1, settings }));
});
afterEach(() => act(() => root?.unmount()));

it('暂缓名单文本去重、小写、保留备注，无效行单列', () => {
  const { holds, bad } = textToHolds(`${sha('A')} 纪要 一\n\n${sha('a')}\nnot-a-sha 备注`);
  expect(holds).toEqual([{ sha256: sha('a'), note: '纪要 一' }]);
  expect(bad).toEqual(['not-a-sha 备注']);
  expect(textToHolds(holdsToText(holds)).holds).toEqual(holds);
});

it('读取设置，改映射与暂缓后带版本号保存，成功后采用新版本', async () => {
  await render();
  expect(button('保存').props.disabled).toBe(true);
  expect(field('holds').props.value).toBe(`${sha('a')} 会议纪要`);
  await change('ws-99wiki', 'default');
  await change('holds', `${sha('a')} 会议纪要\n${sha('b')}`);
  expect(text()).toContain('未保存');
  expect(root.root.findByType('section').props['data-dirty']).toBe(true);
  await click('保存');
  expect(api.save).toHaveBeenCalledOnce();
  expect(api.save).toHaveBeenCalledWith(4, {
    ...view.settings, workspaces: { '98wiki': 'default', '99wiki': 'default' },
    holds: [{ sha256: sha('a'), note: '会议纪要' }, { sha256: sha('b'), note: '' }],
  });
  expect(text()).toContain('已保存');
  expect(root.root.findByType('section').props['data-dirty']).toBe(false);
  expect(button('保存').props.disabled).toBe(true);
  await change('interval', '45');
  expect(text()).not.toContain('已保存');
  await click('保存');
  expect(api.save).toHaveBeenLastCalledWith(5, expect.objectContaining({ ingestIntervalMinutes: 45 }));
});

it('暂缓名单有无效行时不保存，放弃后恢复原始内容', async () => {
  await render();
  await change('holds', sha('a') + '\n\noops');
  expect(button('保存').props.disabled).toBe(true);
  await click('保存');
  expect(api.save).not.toHaveBeenCalled();
  expect(text()).toContain('不是有效指纹');
  expect(text()).toContain('第 3 行');
  await click('放弃修改');
  expect(field('holds').props.value).toBe(`${sha('a')} 会议纪要`);
  expect(text()).not.toContain('不是有效指纹');
  expect(button('保存').props.disabled).toBe(true);
  expect(api.get).toHaveBeenCalledOnce();
});

it('读取失败可重试，只有配置了公共事务来源才显示其映射', async () => {
  api.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    ...view,
    settings: { ...view.settings, workspaces: { ...view.settings.workspaces, 'public-affairs': 'default' } },
  });
  await render();
  expect(root.root.findByProps({ role: 'alert' })).toBeTruthy();
  expect(root.root.findAllByType('input')).toHaveLength(0);
  await click('重试');
  expect(api.get).toHaveBeenCalledTimes(2);
  await change('ws-public-affairs', '99wiki');
  await click('保存');
  expect(api.save).toHaveBeenCalledWith(4, expect.objectContaining({
    workspaces: { ...view.settings.workspaces, 'public-affairs': '99wiki' },
  }));
});

it('关闭时禁用关联字段，开启后验证整数、时间和边界，保存使用数值', async () => {
  await render();
  expect(field('tier').props.disabled).toBe(true);
  expect(field('enrich-at').props.disabled).toBe(true);
  expect(field('max').props.disabled).toBe(true);
  await change('auto', true);
  await change('enrich', true);
  expect(field('tier').props.disabled).toBe(false);
  expect(field('enrich-at').props.disabled).toBe(false);
  for (const [name, value] of [['interval', ''], ['interval', '14'], ['interval', '1441'], ['interval', '30.5'],
    ['max', '0'], ['max', '1001'], ['max', '1.2'], ['enrich-at', ''], ['enrich-at', '25:30']]) {
    await change(name, value);
    expect(field(name).props['aria-invalid']).toBe(true);
    await click('保存');
    expect(api.save).not.toHaveBeenCalled();
    await change(name, name === 'interval' ? '1440' : name === 'max' ? '1' : '22:10');
  }
  await change('tier', 'high');
  await click('保存');
  expect(api.save).toHaveBeenCalledWith(4, {
    ...view.settings, autoPublish: { enabled: true, minSignalTier: 'high' }, ingestIntervalMinutes: 1440,
    enrichment: { enabled: true, dailyAt: '22:10', maxPerRun: 1 },
  });
});

it('重新关闭每日分析时不会提交无效的临时输入', async () => {
  await render();
  await change('enrich', true);
  await change('max', '');
  await change('enrich', false);
  await change('meeting', false);
  await click('保存');
  expect(api.save).toHaveBeenCalledWith(4, { ...view.settings, autoHoldMeetingFiles: false });
});

it('工作区缺失时要求重选，限制理由和备注长度', async () => {
  api.get.mockResolvedValueOnce({ ...view, workspaces: [view.workspaces[0]] });
  await render();
  expect(field('ws-99wiki').props['aria-invalid']).toBe(true);
  await change('ws-99wiki', 'default');
  await change('secret', '密'.repeat(21));
  expect(field('secret').props['aria-invalid']).toBe(true);
  await change('secret', '成本、价格');
  await change('holds', `${sha('a')} ${'字'.repeat(201)}`);
  expect(field('holds').props['aria-invalid']).toBe(true);
  await click('保存');
  expect(api.save).not.toHaveBeenCalled();
});

it('保存失败仍可重试，409 保留草稿且禁止覆盖，明确放弃后读取新版本', async () => {
  api.save.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce({ response: { status: 409 } });
  await render();
  await change('interval', '60');
  await click('保存');
  expect(root.root.findByProps({ role: 'alert' })).toBeTruthy();
  expect(field('interval').props.value).toBe('60');
  await click('保存');
  expect(button('保存').props.disabled).toBe(true);
  expect(field('interval').props.value).toBe('60');
  api.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...view, revision: 7 });
  await click('放弃修改并刷新');
  expect(field('interval').props.value).toBe('60');
  expect(button('保存').props.disabled).toBe(true);
  await click('放弃修改并刷新');
  expect(field('interval').props.value).toBe('30');
  await change('interval', '15');
  await click('保存');
  expect(api.save).toHaveBeenLastCalledWith(7, expect.objectContaining({ ingestIntervalMinutes: 15 }));
});

it('保存时锁定字段并拦截连续提交', async () => {
  let complete!: (next: ArchiveSettingsView) => void;
  api.save.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  await render();
  await change('interval', '100');
  await act(async () => {
    const onSave = button('保存').props.onClick;
    void onSave();
    void onSave();
  });
  expect(api.save).toHaveBeenCalledOnce();
  expect(field('interval').props.disabled).toBe(true);
  expect(button('放弃修改').props.disabled).toBe(true);
  await act(async () => complete({ ...view, revision: 5 }));
  expect(field('interval').props.disabled).toBe(false);
});

it('只修改抽取间隔时保留既有保密理由和暂缓备注中的空格', async () => {
  const settings = {
    ...view.settings, secretReasons: ['项目 A', '内部  往来'],
    holds: [{ sha256: sha('f'), note: '周会  资料' }],
  };
  api.get.mockResolvedValueOnce({ ...view, settings });
  await render();
  await change('interval', '15');
  await click('保存');
  expect(api.save).toHaveBeenCalledWith(4, { ...settings, ingestIntervalMinutes: 15 });
});
