/**
 * G-T4：卡点面板并入承诺看板的逾期列（D-T1）。
 * 现状「卡点雷达」与看板「逾期」列是同一份承诺的两种算法，答案不一致；
 * 卡点还拿会议日期/创建时间当截止日，把「没有死线」系统性变成「后续卡点」。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');
const tower = () => read('webapp/src/apps/ceo/rooms/Tower/index.tsx');
const kanban = () => read('webapp/src/apps/ceo/rooms/Tower/CommitmentKanban.tsx');

describe('G-T4 卡点并入看板', () => {
  it('Tower 首屏不再有独立的卡点雷达面板', () => {
    const src = tower();
    expect(src).not.toContain('BlockerList');
    expect(src).not.toContain('卡点雷达');
  });

  it('承诺看板承接逾期列', () => {
    expect(kanban()).toContain('⊗ 逾期');
  });

  it('看板区分「没有承诺」与「查询失败」，不再静默渲染空列', () => {
    const src = kanban();
    expect(src).toContain('承诺看板查询失败');
    expect(src).toContain('loadState');
  });

  it('接口不随面板一起删：/tower/blockers 与 dashboard 的卡点字段仍在', () => {
    expect(read('api/src/modules/ceo/rooms/tower/router.ts')).toContain("'/blockers'");
    expect(read('api/src/modules/ceo/rooms/tower/service.ts')).toContain('blockerTotal');
  });
});