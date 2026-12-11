// CEO 房间首屏：读取失败不得显示成"暂无数据 / 需要补资料"
// Relates: 03-architecture/ADR/006-ceo-snr-audit-2026-12-10.md §12 R-1（G-R1）
//
// 背景：三室 hero 曾用 `.then(r => r.ok ? r.json() : null).catch(() => setX(null))`，
// 接口 500 时界面显示"暂无报告。需要近期会议里记录的决策"之类的话，
// 把用户引向补资料，而真实原因是接口坏了。
//
// webapp 没有测试运行器，守卫放在 api 的 tests/unit 里静态扫描源码。

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOMS = resolve(HERE, '../../../../webapp/src/apps/ceo/rooms');

/** 受守卫的首屏文件 */
const FILES = [
  'WarRoom/Premortem.tsx',
  'Situation/BlindspotRadar.tsx',
  'Balcony/ThreeQuestions.tsx',
  'Compass/index.tsx',
  'Situation/index.tsx',
];

function code(rel: string): string {
  return readFileSync(join(ROOMS, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('CEO 房间首屏 · 读取失败可见（G-R1）', () => {
  it.each(FILES)('%s 不把失败的响应折成 null', (rel) => {
    const src = code(rel);
    // r.ok ? r.json() : null —— 非 2xx 被当成"没有数据"
    expect(src).not.toMatch(/\.ok\s*\?\s*\w+\.json\(\)\s*:\s*null/);
    // .then((r) => r.json()) —— 不看状态码
    expect(src).not.toMatch(/\.then\(\s*\(?\s*\w+\s*\)?\s*=>\s*\w+\.json\(\)\s*\)/);
  });

  it.each(FILES)('%s 用 readRoomJson 解析并渲染 LoadError', (rel) => {
    const src = code(rel);
    expect(src).toMatch(/readRoomJson/);
    expect(src).toMatch(/<LoadError\b/);
  });

  it('readRoomJson 对非 2xx 与 ok:false 抛错', () => {
    const src = readFileSync(join(ROOMS, '_shared/DataState.tsx'), 'utf8');
    expect(src).toMatch(/export async function readRoomJson/);
    expect(src).toMatch(/!res\.ok\s*\|\|\s*data == null\s*\|\|\s*data\.ok === false/);
  });
});
