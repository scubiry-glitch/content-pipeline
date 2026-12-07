/**
 * 默认生成模式策略：重要会议（手动勾选 / 自动识别）且转写不超长 → claude-cli（cp）；其余 → staged
 */
import { describe, it, expect } from 'vitest';
import { detectImportance, resolveAutoMode, parseImportantField, CP_MAX_CHARS_DEFAULT } from '../../../src/modules/meeting-notes/runs/modePolicy.js';

const plain = '张三：这周进度正常。\n李四：好的，下周继续。';

describe('detectImportance', () => {
  it('手动勾选优先：true / false 都直接采用', () => {
    expect(detectImportance({ title: '周会', content: plain, manual: true })).toMatchObject({ important: true, source: 'manual' });
    expect(detectImportance({ title: '董事会决议', content: plain, manual: false })).toMatchObject({ important: false, source: 'manual' });
  });
  it('自动：标题命中重要关键词', () => {
    const r = detectImportance({ title: '2027 战略规划会', content: plain });
    expect(r).toMatchObject({ important: true, source: 'auto' });
    expect(r.reason).toMatch(/战略/);
  });
  it('自动：会议类型为战略 / 路演', () => {
    expect(detectImportance({ title: 'x', content: plain, meetingKind: 'strategy_roadshow' })).toMatchObject({ important: true, source: 'auto' });
  });
  it('自动：正文里重要信号出现 ≥3 次才算（避免一次顺口提及）', () => {
    expect(detectImportance({ title: '沟通', content: '我们决定先这样。' + plain }).important).toBe(false);
    expect(detectImportance({ title: '沟通', content: '最终决定签约。投资方同意。拍板了，正式签约。' }).important).toBe(true);
  });
  it('普通周会：不重要', () => {
    expect(detectImportance({ title: '周会', content: plain, meetingKind: 'internal_ops' })).toMatchObject({ important: false, source: 'auto' });
  });
});

describe('resolveAutoMode', () => {
  it('重要且不超长 → claude-cli', () => {
    const d = resolveAutoMode({ title: '董事会', content: plain });
    expect(d).toMatchObject({ mode: 'claude-cli', important: true, auto: true });
  });
  it('重要但超长 → staged，原因写明', () => {
    const d = resolveAutoMode({ title: '董事会', content: 'x'.repeat(CP_MAX_CHARS_DEFAULT + 1) });
    expect(d.mode).toBe('staged');
    expect(d.reason).toMatch(/超过/);
  });
  it('MN_CP_MAX_CHARS 可调；MN_AUTO_CP=0 关闭 cp', () => {
    expect(resolveAutoMode({ title: '董事会', content: 'x'.repeat(100) }, { MN_CP_MAX_CHARS: '50' } as any).mode).toBe('staged');
    expect(resolveAutoMode({ title: '董事会', content: plain }, { MN_AUTO_CP: '0' } as any).mode).toBe('staged');
  });
  it('不重要 → staged', () => {
    expect(resolveAutoMode({ title: '周会', content: plain })).toMatchObject({ mode: 'staged', important: false });
  });
});

describe('parseImportantField', () => {
  it('true/1/yes/on → true；false/0/no/off → false；其它 → undefined', () => {
    for (const v of ['true', '1', 'yes', 'on']) expect(parseImportantField(v)).toBe(true);
    for (const v of ['false', '0', 'no', 'off']) expect(parseImportantField(v)).toBe(false);
    for (const v of [undefined, '', 'maybe']) expect(parseImportantField(v)).toBeUndefined();
  });
});

import { decideUploadMode } from '../../../src/modules/meeting-notes/runs/modePolicy.js';

describe('decideUploadMode（上传入口：请求 > 来源默认 > 策略）', () => {
  const base = { title: '周会', content: plain };
  it('请求显式指定模式：照用，不走策略', () => {
    expect(decideUploadMode({ ...base, requestedMode: 'api-oneshot' })).toEqual({ ok: true, mode: 'api-oneshot', decision: null });
  });
  it('请求 mode=auto 或空：走策略（即使来源有默认也不用）只在 auto 时', () => {
    expect(decideUploadMode({ ...base, requestedMode: 'auto', sourceDefaultMode: 'api-oneshot' })).toMatchObject({ ok: true, mode: 'staged', decision: { auto: true } });
  });
  it('请求未指定、来源有默认：用来源默认', () => {
    expect(decideUploadMode({ ...base, sourceDefaultMode: 'multi-axis' })).toEqual({ ok: true, mode: 'multi-axis', decision: null });
  });
  it('都没指定：策略；重要（手动勾选）→ claude-cli', () => {
    const r = decideUploadMode({ ...base, important: true });
    expect(r).toMatchObject({ ok: true, mode: 'claude-cli', decision: { important: true, importanceSource: 'manual' } });
  });
  it('非法模式 → ok=false', () => {
    expect(decideUploadMode({ ...base, requestedMode: 'bogus' }).ok).toBe(false);
  });
  it('来源默认是非法值：忽略，走策略', () => {
    expect(decideUploadMode({ ...base, sourceDefaultMode: 'bogus' })).toMatchObject({ ok: true, mode: 'staged' });
  });
  it('P1.9 试点工作区命中 MN_STAGED_PILOT_WORKSPACES 时，即使是重要会议也默认走 staged；显式请求仍优先生效', () => {
    const pilotWs = '61307c1b-f493-45d2-803d-1250ad26c14c';
    const env = { MN_STAGED_PILOT_WORKSPACES: pilotWs } as any;
    const autoRes = decideUploadMode({ title: '董事会战略会', content: plain, workspaceId: pilotWs }, env);
    expect(autoRes).toMatchObject({ ok: true, mode: 'staged', decision: { auto: true } });

    const otherWs = decideUploadMode({ title: '董事会战略会', content: plain, workspaceId: '00000000-0000-0000-0000-000000000001' }, env);
    expect(otherWs).toMatchObject({ ok: true, mode: 'claude-cli' });

    const explicit = decideUploadMode({ title: '董事会战略会', content: plain, workspaceId: pilotWs, requestedMode: 'claude-cli' }, env);
    expect(explicit).toEqual({ ok: true, mode: 'claude-cli', decision: null });
  });
});
