/**
 * G-B9：董事会厅 ③ 外脑批注折进二级 tab（P2）。
 * ③ 是「外部专家与观察者批注」，和 ① 董事关切雷达同做一件事——收集
 * 本房间之外的质疑声音，两块的用途要读标题才分得清；而且批注常年只有
 * 零星几条，却常驻占半个网格、每次都发一条请求。
 * 处置：① ③ 合成一个 Block，两个 tab 切换；未选中的 tab 不挂载，
 * 也就不会发请求。能力全保留。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p: string) => readFileSync(join(REPO, p), 'utf8');

const index = () => read('webapp/src/apps/ceo/rooms/Boardroom/index.tsx');
const tabs = () => read('webapp/src/apps/ceo/rooms/Boardroom/ConcernAnnotationsTabs.tsx');

describe('G-B9 · ③ 不再是独立常驻面板', () => {
  it('没有独立的 ③ 面板', () => {
    expect(index()).not.toMatch(/num="③/);
  });

  it('关切雷达与外脑批注合进一个 Block', () => {
    expect(index()).toMatch(/ConcernAnnotationsTabs/);
  });
});

describe('G-B9 · 两个 tab，能力不删', () => {
  it('两个 tab 都用真实数据源', () => {
    const src = tabs();
    expect(src).toMatch(/ConcernsRadar/);
    expect(src).toMatch(/AnnotationsList/);
  });

  it('未激活的 tab 不挂载（惰性，未选中不发请求）', () => {
    const src = tabs();
    expect(src).toMatch(/tab === 'concerns' && <ConcernsRadar \/>/);
    expect(src).toMatch(/tab === 'annotations' && <AnnotationsList \/>/);
  });
});