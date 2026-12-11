// CEO 首页卡片收敛到 3 个元素：一句结论、一个状态、更新时间（G-H4 / D-H5）
// Relates: 03-architecture/ADR/006-ceo-snr-audit-2026-12-10.md §12 H-7
//
// 原卡片 8 个元素 × 6：分数、结论、待补资料、追问、发现数、待更新标记、日期、议程按钮。
// 状态判定是纯函数（webapp shared/roomPulse.ts，只有类型 import），这里直接导入测试。

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { roomStatus } from '../../../../webapp/src/apps/ceo/shared/roomPulse';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = resolve(HERE, '../../../../webapp/src/apps/ceo/CEOHomePane.tsx');

const base = {
  room: 'tower' as const, featureName: 'x', rowId: 'r1', headline: '结论', topQuestion: null,
  findingCount: 3, highSeverityCount: 1, generatedAt: '2026-12-10T00:00:00Z', prismScore: 0.5,
  loadFailed: false, stale: false, mutedCount: 0, newCount: null, persistingCount: null, agendaKey: 'manual:fk.tower.x',
};
const pulse = (done: string[] = []) => ({ rooms: {}, plannedCount: 0, savedSourceKeys: [], doneSourceKeys: done, prismComputedAt: null });

describe('roomStatus · 每张卡只给一个状态', () => {
  it.each([
    ['读取失败', { loadFailed: true }],
    ['待补资料', { headline: null, inputHint: '缺会议' }],
    ['尚未生成', { headline: null, rowId: null }],
    ['已陈旧', { stale: true }],
    ['已全部处理', { mutedCount: 3 }],
    ['2 条新发现', { newCount: 2, persistingCount: 1 }],
    ['3 条与上次相同', { newCount: 0, persistingCount: 3 }],
    ['3 条待看', {}],
  ])('%s', (label, o) => {
    expect(roomStatus({ ...base, ...o } as any, pulse()).label).toBe(label);
  });

  it('已办结优先于陈旧与新发现', () => {
    expect(roomStatus({ ...base, stale: true, newCount: 2 } as any, pulse(['manual:fk.tower.x'])).label).toBe('已办结');
  });

  it('已处理的不计入"待看"', () => {
    expect(roomStatus({ ...base, mutedCount: 1 } as any, pulse()).label).toBe('2 条待看');
  });
});

describe('CEOHomePane · 卡片只渲染三个元素', () => {
  const src = readFileSync(HOME, 'utf8');
  const card = src.slice(src.indexOf('function RoomCard'));

  it('卡片使用 roomStatus', () => {
    expect(card).toMatch(/roomStatus\(/);
  });

  it.each([
    ['追问', /item\?\.topQuestion/],
    ['议程按钮', /<AgendaButton/],
    ['发现数', /条发现/],
    ['分数徽标', /className=\{'ceo-score/],
  ])('卡片不再渲染%s', (_name, re) => {
    expect(card).not.toMatch(re);
  });
});
