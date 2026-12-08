/**
 * 塔台 · 拖延的形状（CEO 房间标志 AI 功能 P5-3）
 */
import { describe, it, expect } from 'vitest';
import {
  buildDelayShape,
  delayShapeMemberHash,
  isSpeakerPlaceholder,
  type DelayShapeFacts,
} from '../../../src/modules/ceo/rooms/tower/delayShape.js';
import { roomOfAxis } from '../../../src/modules/ceo/l4/dirty.js';

const facts: DelayShapeFacts = {
  slippedEdges: 24,
  commitments: [
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `c-z-${i}`, text: `任务 ${i}`, ownerName: '赵一濛', unowned: false,
      status: i < 4 ? 'late' : 'in_progress', dueAt: i < 4 ? '2026-10-01' : null,
      overdueDays: i < 4 ? 30 + i : 0, meetingId: `m-${i}`, meetingTitle: `贵阳例会 ${i}`,
      meetingDate: '2026-11-01', scopes: ['贵阳旅居'], slipped: i < 4,
    })),
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `c-s-${i}`, text: `未点名任务 ${i}`, ownerName: i < 5 ? '说话人 1' : null, unowned: i >= 5,
      status: i < 2 ? 'at_risk' : 'in_progress', dueAt: null,
      overdueDays: 0, meetingId: `ms-${i}`, meetingTitle: `美租对齐 ${i}`,
      meetingDate: '2026-11-10', scopes: ['美租'], slipped: false,
    })),
    {
      id: 'c-done', text: '已完成任务', ownerName: '张玮珈', unowned: false,
      status: 'done', dueAt: '2026-11-01', overdueDays: 0,
      meetingId: 'm-done', meetingTitle: '复盘会', meetingDate: '2026-11-01', scopes: ['美租'], slipped: false,
    },
  ],
};

describe('Tower · DelayShape 纯函数', () => {
  it('识别说话人占位与空责任人', () => {
    expect(isSpeakerPlaceholder('说话人 1')).toBe(true);
    expect(isSpeakerPlaceholder('Speaker 2')).toBe(true);
    expect(isSpeakerPlaceholder('')).toBe(true);
    expect(isSpeakerPlaceholder('赵一濛')).toBe(false);
  });

  it('准确检出无死线泛滥、单点过载、未具名责任、逾期聚类与闭环断层，并判定根因在会上', () => {
    const audit = buildDelayShape(facts);
    expect(audit.totals).toMatchObject({ total: 21, open: 20, done: 1, late: 4, atRisk: 2, noDue: 16, slippedEdges: 24 });
    expect(audit.rootCause.verdict).toBe('in_meeting');
    const kinds = audit.findings.map((f) => f.kind);
    expect(kinds).toEqual(expect.arrayContaining([
      'no_due_date_epidemic', 'owner_bottleneck', 'unassigned_responsibility', 'chronic_slipped_cluster', 'closure_gap',
    ]));
    expect(audit.findings.find((f) => f.kind === 'owner_bottleneck')!.text).toContain('赵一濛');
  });

  it('指纹与顺序无关；归属 tower 房间', () => {
    const h1 = delayShapeMemberHash(facts);
    const h2 = delayShapeMemberHash({ ...facts, commitments: [...facts.commitments].reverse() });
    expect(h1).toBe(h2);
    expect(roomOfAxis('tower-delay-shape')).toBe('tower');
  });
});
