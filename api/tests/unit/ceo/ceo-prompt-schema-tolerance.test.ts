/**
 * 2026-12-08 实跑发现的两处过严 schema：
 * - boardroom-concerns.raised_count 上限 10，真实数据会超过 → 放宽到 999
 * - war-room-formation 模型有时只给 label 不给 id → id 缺省时用 label 补
 */
import { describe, it, expect } from 'vitest';
import { boardroomConcernsPrompt } from '../../../src/modules/ceo/prompts/boardroom-concerns.js';
import { warRoomFormationPrompt } from '../../../src/modules/ceo/prompts/war-room-formation.js';

describe('CEO prompt schema 容错', () => {
  it('boardroom-concerns 接受 raised_count > 10', () => {
    const shape: any = (boardroomConcernsPrompt.outputSchema as any);
    const concernSchema = shape.shape?.concerns?.element ?? shape._def?.schema?.shape?.concerns?.element;
    const r = concernSchema.shape.raised_count.safeParse(23);
    expect(r.success).toBe(true);
  });

  it('war-room-formation 节点缺 id 时用 label 补', () => {
    const r = warRoomFormationPrompt.outputSchema.safeParse({
      nodes: [{ label: '王总' }, { label: '李经理' }],
      links: [{ source: '王总', target: '李经理', kind: 'supports', temp: 0.3 }],
      conflict_kinds: {},
      gaps: [
        { text: '决策链条中缺少财务视角的独立声音', action: '补一位财务负责人进周会', severity: 'warn' },
        { text: '一线运营的反馈没有进入讨论环节', action: '每周收集一线运营的问题清单', severity: 'info' },
      ],
      conflict_temp: 0.4,
    });
    expect(r.success).toBe(true);
    expect((r as any).data.nodes.map((n: any) => n.id)).toEqual(['王总', '李经理']);
  });
});
