/**
 * G-T7：面板 meta 与实际刷新机制必须一致（D-T4）。
 * 「拖延的形状」写「每周更新」，但没有时间驱动的定时任务——它走的是
 * `markCeoL4Dirty`（承诺/会议变化时标脏）→ `enqueueDirtyCeoL4`（每日 04:30 消费，同一项 7 天内最多一次）。
 * 真实机制是「变化驱动 + 7 天节流」，不是「每周更新」。
 * 这里不新增周定时：输入没变时强制跑一次只会多一次无意义 LLM 调用（memberHash 未变照样跳过），
 * 与信噪比目标相反。改为把机制写进文案，并守住「它在自动刷新池里」这个前提。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MANUAL_ONLY_AXES } from '../../../src/modules/ceo/l4/autoRefresh.js';
import { axesForRooms } from '../../../src/modules/ceo/l4/dirty.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('拖延的形状的自动刷新前提', () => {
  it('tower-delay-shape 在 Tower 的自动刷新池里（否则「自动更新」是空话）', () => {
    expect(axesForRooms(['tower'])).toContain('tower-delay-shape');
  });

  it('它不在 MANUAL_ONLY_AXES 里（不需要人工输入才跑）', () => {
    expect(MANUAL_ONLY_AXES as readonly string[]).not.toContain('tower-delay-shape');
  });
});

describe('面板 meta 与实际机制一致', () => {
  it('不再声称「每周更新」，改为说明真实机制', () => {
    const src = readFileSync(join(REPO, 'webapp/src/apps/ceo/rooms/Tower/index.tsx'), 'utf8');
    expect(src).not.toContain('每周更新');
    expect(src).toMatch(/变化时更新|7 天内最多一次/);
  });
});