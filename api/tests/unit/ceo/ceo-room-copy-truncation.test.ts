// CEO 房间：截断要告知总数；刷新文案要与实际调度一致
// Relates: 03-architecture/ADR/006-ceo-snr-audit-2026-12-10.md §12 R-3 / R-4（G-R5）
//
// 刷新事实（l4/autoRefresh.ts）：hero 没有固定的周定时；每天 04:30 检查输入是否变化（dirty），
// 变化才入队，同一生成项 7 天内最多一次，输入指纹不变直接跳过。"每周自动 / 每周更新"不成立。

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOMS = resolve(HERE, '../../../../webapp/src/apps/ceo/rooms');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}
const read = (rel: string) => readFileSync(join(ROOMS, rel), 'utf8');

describe('CEO 房间 · 刷新文案（G-R5）', () => {
  it('rooms/** 不再声称"每周自动 / 每周更新 / 每周自动刷新"', () => {
    const hits = walk(ROOMS).flatMap((f) =>
      readFileSync(f, 'utf8').split('\n')
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => /每周自动|每周更新/.test(line))
        .map(({ i }) => `${relative(ROOMS, f)}:${i + 1}`));
    expect(hits).toEqual([]);
  });

  it('作战室、态势室、董事会厅 hero 写明"输入变化时更新（7 天内最多一次）"', () => {
    for (const rel of ['WarRoom/index.tsx', 'Situation/index.tsx', 'Boardroom/index.tsx']) {
      expect(read(rel), rel).toContain('输入变化时更新（7 天内最多一次）');
    }
  });
});

describe('CEO 房间 · 截断告知总数（G-R5）', () => {
  it('盲区雷达只显示前 8 项时写明"显示 N / 共 M"', () => {
    expect(read('Situation/BlindspotRadar.tsx')).toMatch(/显示 \{topBlinds\.length\} \/ 共 \{radar\.blindspots\.length\}/);
  });

  it('言行对账：会议流向与推荐主线的截断写明总数', () => {
    const src = read('Compass/SayDoAudit.tsx');
    expect(src).toMatch(/显示 \{FLOW_LIMIT\} \/ 共 \{activeLines\.length\} 条/);
    expect(src).toMatch(/显示 \{recommended\.length\} \/ 共 \{candidates\.size\} 个候选/);
  });
});
