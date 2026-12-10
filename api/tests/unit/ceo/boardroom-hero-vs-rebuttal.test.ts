/**
 * G-B8：董事会厅 hero 三问 vs ⑤ 反方演练（D-B2）。
 * 两处回答的是同一个问题——「别人会怎么质疑我」：⓪ 里的 hero questions
 * 是每周自动产出的三个必答题，⑤ 是按需 LLM 生成的攻击/防守。常驻并排
 * 等于同一信号出现两次，而且 ⑤ 绝大多数时候是空的（要点按钮才生成）。
 * 处置：保留 hero 三问，⑤ 折叠进 ⓪ 的展开区，能力不删、不再占首屏。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p: string) => readFileSync(join(REPO, p), 'utf8');

const index = () => read('webapp/src/apps/ceo/rooms/Boardroom/index.tsx');
const consistency = () => read('webapp/src/apps/ceo/rooms/Boardroom/ConsistencyAudit.tsx');

describe('G-B8 · ⑤ 不再作为常驻面板与 hero 三问并列', () => {
  it('没有独立的 ⑤ 面板', () => {
    expect(index()).not.toMatch(/num="⑤/);
  });

  it('反方演练能力保留（组件仍被渲染）', () => {
    expect(index()).toMatch(/RebuttalRehearsal/);
  });

  it('反方演练收在 <details> 展开区里，带「按需生成」说明', () => {
    const src = index();
    const at = src.indexOf('<RebuttalRehearsal');
    expect(at).toBeGreaterThan(-1);
    const before = src.slice(0, at);
    // 最近一个 <details> 在 <RebuttalRehearsal 之前，且其间没有 </details>
    const open = before.lastIndexOf('<details');
    const close = before.lastIndexOf('</details>');
    expect(open, '反方演练不在任何 <details> 里，仍会占首屏').toBeGreaterThan(close);
    expect(before.slice(open)).toMatch(/按需/);
  });
});

describe('G-B8 · hero 三问仍在', () => {
  it('⓪ 面板仍渲染 HeroQuestions', () => {
    expect(consistency()).toMatch(/HeroQuestions/);
  });

  it('房间不再有第二个「三个最尖锐的攻击」标题', () => {
    const src = index();
    const hits = src.match(/三个最尖锐的攻击/g) ?? [];
    expect(hits.length).toBeLessThanOrEqual(1);
  });
});