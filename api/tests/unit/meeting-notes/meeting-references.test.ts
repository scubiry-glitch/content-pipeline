import { describe, expect, it } from 'vitest';
import {
  referenceAudit,
  deliveryAudit,
  deliveryChoices,
} from '../../../scripts/knowledge/meeting-references.js';
const docs = [{ id: 'a', family: 'x' }, { id: 'b', family: 'x' }, { id: 'c' }, { id: 'd', family: 'x' }];
const ref = (meetingId: string, scopeId: string, confirmed = false, kind = 'project') => ({
  meetingId,
  scopeId,
  kind,
  confirmed,
});
const refs = [
  ref('a', 'p', true),
  ref('b', 'q'),
  ref('a', 'r', true, 'client'),
  ref('b', 's', false, 'client'),
  ref('b', 'r', false, 'client'),
  ref('c', 'p'),
  ref('hidden', 'p'),
];
describe('匿名参照审计', () => {
  it('只看可见记录，按同场组计数，不将同组内缺参照的记录当作冲突', () => {
    const out = referenceAudit(docs, refs, new Set());
    expect(out.project).toEqual({
      records: 3,
      withOperator: 1,
      multiple: 1,
      disjoint: 1,
      partial: 1,
      excluded: 0,
    });
    expect(out.client).toEqual({
      records: 2,
      withOperator: 1,
      multiple: 1,
      disjoint: 0,
      partial: 1,
      excluded: 0,
    });
  });
  it('保留无参照记录作为覆盖分母，计算达到目标至少需要核验多少份', () => {
    expect(referenceAudit(docs, refs, new Set()).unreferenced).toEqual({
      records: 1,
      required: 1,
      actions: 0,
    });
    expect(
      referenceAudit(
        [{ id: 'a' }, { id: 'b', nodes: [{ kind: 'mn.decision' }] }],
        [ref('a', 'x', false, 'client'), ref('b', 'q')],
        new Set(['b:q']),
      ).unreferenced,
    ).toEqual({ records: 1, required: 1, actions: 1 });
    expect(referenceAudit([], [], new Set()).unreferenced.required).toBe(0);
  });
  it('人工排除单列，排除的标签不支持一致性', () => {
    const result = referenceAudit(docs, refs, new Set(['b:r']));
    expect(result.client.disjoint).toBe(1);
    expect(result.client.excluded).toBe(1);
  });
  it('仅执行方对照不投射接收方，不把交付物或节点内容带进覆盖报告', () => {
    const rows = [
      { meeting: 'a', scope: 'r', role: 'provider' as const, object: '内部样品' },
      { meeting: 'b', scope: 's', role: 'recipient' as const, object: '内部样品' },
    ];
    expect(deliveryChoices(rows, true)).toEqual([{ meeting: 'a', scope: 'r' }]);
    expect(deliveryChoices(rows, false)).toEqual([
      { meeting: 'a', scope: 'r' },
      { meeting: 'b', scope: 's' },
    ]);
  });
  it('交付方向、操作人、无参照分开核对，不输出原文或身份', () => {
    const result = deliveryAudit(
      [
        { meeting: 'a', scope: 'r', role: 'provider' },
        { meeting: 'b', scope: 'q', role: 'recipient' },
        { meeting: 'c', scope: 's', role: 'provider' },
      ],
      refs,
    );
    expect(result.provider).toEqual({
      matched: 1,
      different: 0,
      noReference: 1,
      matchedWithOperator: 1,
      differentWithOperator: 0,
    });
    expect(result.recipient).toEqual({
      matched: 0,
      different: 1,
      noReference: 0,
      matchedWithOperator: 0,
      differentWithOperator: 0,
    });
  });
});
