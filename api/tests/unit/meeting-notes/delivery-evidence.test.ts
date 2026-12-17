import { describe, it, expect, vi } from 'vitest';
import { deliveryEvidence, readDelivery } from '../../../src/modules/meeting-notes/scope/deliveryEvidence.js';
import type {
  BusinessMeeting,
  BusinessScope,
} from '../../../src/modules/meeting-notes/scope/businessScope.js';

const action = '远帆集团向山海公司交付巡检报告';
const triple = '远帆集团|山海公司|巡检报告';
const m: BusinessMeeting = {
  id: 'm',
  when: '2020',
  title: 'secret',
  goals: ['secret'],
  text: action,
  links: new Set(),
  nodes: [
    { key: 'd', kind: 'mn.decision', text: action },
    { key: 'c', kind: 'mn.commitment', text: action },
    { key: 'x', kind: 'topic', text: '山海公司代办' },
  ],
};
const s: BusinessScope = { id: 'a', kind: 'client', name: '远帆集团', status: 'active' };
const r: BusinessScope = { ...s, id: 'b', name: '另一公司', aliases: ['山海公司'] };
describe('本场交付证据', () => {
  it('按原文和执行记录核对交付两端，保留可追溯节点', async () => {
    const judge = vi.fn(async (_: string[]) => [triple]);
    const out = await deliveryEvidence([m], [s, r], [], new Set(), judge);
    expect(judge).toHaveBeenCalledWith([action]);
    expect(out.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          meeting: 'm',
          scope: 'a',
          role: 'provider',
          object: '巡检报告',
          node: 'c',
        }),
        expect.objectContaining({ meeting: 'm', scope: 'b', role: 'recipient' }),
      ]),
    );
    expect(out.links).toHaveLength(2);
  });
  it.each([
    '0',
    '远帆集团|山海公司|报告。',
    '远帆集团|山海公司|巡检报告|其他',
    '远帆集团|远帆集团|巡检报告',
    '远帆集团|路人|巡检报告',
    '远帆集团|-|山海公司',
    '远帆集团|-|不存在',
    '远帆集团|-|报',
    '远帆|-|巡检报告',
    '远帆集团|-|巡检报告\n0',
  ])('拒绝无效或无来源结果 %s', (v) => {
    expect(readDelivery(action, action, '远帆集团', v, ['山海公司'])).toBeUndefined();
  });
  it('证据不可跨段拼接，也不能用排除语境作证', () => {
    for (const raw of [
      '远帆集团',
      '远帆集团' + '哦'.repeat(200) + '巡检报告',
      '远帆集团不参与巡检报告',
      '远帆集团参会！另一方提交巡检报告',
    ])
      expect(readDelivery(action, raw, s.name, triple, [])).toBeUndefined();
  });
  it('缩写须独立出现，不能用相似英文单词或较长全名的一部分作证', async () => {
    const en = 'SC负责设计落地灯';
    expect(readDelivery(en, 'SCM负责设计落地灯', 'SC', 'SC|-|落地灯', [])).toBeUndefined();
    const short = { ...s, name: '远帆' };
    const longer = { ...s, id: 'longer' };
    const out = await deliveryEvidence(
      [
        {
          ...m,
          text: '远帆参会。远帆集团交付巡检报告',
          nodes: [{ key: 'c', kind: 'mn.decision', text: '远帆交付巡检报告' }],
        },
      ],
      [short, longer],
      [],
      new Set(),
      async () => ['远帆|-|巡检报告'],
    );
    expect(out.links).toEqual([]);
  });
  it('模型错位则整批弃权', async () => {
    expect((await deliveryEvidence([m], [s], [], new Set(), async () => [triple, triple])).links).toEqual([]);
  });
  it('已拒绝、非活跃、跨类型重名和全名中的简称不产生关联', async () => {
    const duplicate = { ...s, id: 'p', kind: 'project' as const };
    for (const catalog of [
      [{ ...s, status: 'merged' }],
      [s, duplicate],
      [
        { ...s, name: '远帆' },
        { ...s, id: 't', status: 'closed' },
      ],
    ]) {
      const out = await deliveryEvidence([m], catalog, [], new Set(), async (rows) =>
        rows.map(() => '远帆|-|巡检报告'),
      );
      expect(out.links).toEqual([]);
    }
    const out = await deliveryEvidence([m], [s], [], new Set(['m:a']), async () => [triple]);
    expect(out.links).toEqual([]);
    expect(out.stats.excluded).toBe(1);
  });
  it('隐藏目录的对照只依据本场执行证据，不使用分组别名替换角色', async () => {
    const out = await deliveryEvidence(
      [m, { ...m, id: 'n', text: '远帆集团' }],
      [],
      [{ name: s.name, evidence: ['m', 'n'], kind: 'client' }],
      new Set(),
      async () => [triple],
    );
    expect(out.allowed('m', s.name)).toBe(true);
    expect(out.allowed('n', s.name)).toBe(false);
    expect(out.allowed('m', '山海公司')).toBe(false);
    expect(out.links).toEqual([]);
  });
});
