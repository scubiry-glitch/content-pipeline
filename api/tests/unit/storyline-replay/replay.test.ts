import { describe, expect, it } from 'vitest';
import { replay, series, type Mode } from '../../helpers/storylineReplay.js';

describe('ADR-008 S0.1 · 两端对账与时间回放', () => {
  for (const mode of ['empty', 'existing'] as Mode[]) {
    it(mode + ' 逐场隔离未来证据，重放与逆序交付最终一致', async () => {
      const frames = await series(mode);
      expect(frames).toHaveLength(8);
      for (const [i, frame] of frames.entries()) {
        expect(frame.rows.every((r) => r.meeting <= i + 1)).toBe(true);
        expect(frame.checks.map((c) => c.target)).toEqual(['subject', 'scope', 'storyline']);
        expect(frame.rows.length).toBeGreaterThan(i);
      }
      // 基线锁定的是可观察差异。后续实现改变结果时，同步审阅每场的缺失项。
      const missing = (target: string) =>
        frames.flatMap((frame, i) => (frame.checks.some((c) => c.target === target && c.pass) ? [] : [i + 1]));
      const all = [1, 2, 3, 4, 5, 6, 7, 8];
      expect(missing('subject')).toEqual(mode === 'empty' ? all : [3, 7]);
      expect(missing('scope')).toEqual(mode === 'empty' ? all : all.slice(1));
      expect(missing('storyline')).toEqual(mode === 'empty' ? all : all.slice(2));
      const order = [8, 7, 6, 5, 4, 3, 2, 1, 8, 1];
      expect(await replay(mode, order)).toEqual(frames[7]);
      expect((await replay(mode, [8])).rows.map((r) => r.meeting)).toEqual([8]);
    });
  }
  it('空工作区识别缺主体和策略关闭，不把零线当作零输入', async () => {
    const x = await replay('empty');
    expect(x.cards.length).toBeGreaterThan(0);
    expect(x.lines).toHaveLength(0);
    expect(x.rows.find((r) => r.id === 'q2')).toMatchObject({ reason: 'subject', candidate: true });
    expect(x.rows.find((r) => r.id === 'd1')).toMatchObject({ reason: 'disabled', candidate: false });
    expect(x.rows.find((r) => r.id === 'r1')?.reason).toBe('risk');
    expect(x.checks.every((c) => !c.pass)).toBe(true);
  });
  it('存量路由与最终归属分别计数，人工排除后原始证据仍可见', async () => {
    const before = await replay('existing');
    expect(before.rows.find((r) => r.id === 'q2')).toMatchObject({ hit: true, visible: true });
    const after = await replay('existing', undefined, { exclude: 'q2' });
    expect(after.rows.find((r) => r.id === 'q2')).toMatchObject({ hit: true, visible: false, reason: 'excluded' });
    expect(after.cards).toEqual(before.cards);
    expect(after.rows.find((r) => r.id === 'q5')?.reason).toBe('topic');
  });
  it('识别同一问题分散与同一机构误合，建议不计作已打标', async () => {
    const x = await replay('existing');
    expect(x.fragmented).toContain('付款');
    expect(x.mixed.some((ids) => ids.includes('d1') && ids.includes('d4'))).toBe(true);
    expect(x.suggestions.length).toBeGreaterThan(0);
    expect(x.checks.find((c) => c.target === 'scope')?.pass).toBe(false);
  });
  it('重绑仅改变当前范围，撤回不被旧事件复活', async () => {
    const x = await replay('existing', [1, 2, 3, 4, 1, 2], { outside: [1], withdrawn: ['q2'] });
    expect(x.rows.some((r) => r.meeting === 1 || r.id === 'q2')).toBe(false);
    expect(x.lines?.flat().includes('q2')).toBe(false);
    expect(x.cards.flat().includes('d1')).toBe(false);
    expect(x.rows.some((r) => r.meeting === 3)).toBe(true);
  });
  it('权限过滤先于统计，读取失败单列，不能伪装成无数据', async () => {
    const x = await replay('existing', undefined, { denied: [4], readFailure: true });
    expect(JSON.stringify(x)).not.toContain('"d4"');
    expect(x.rows.filter((r) => r.id !== 'r1').every((r) => r.reason === 'read-error')).toBe(true);
    expect(x.lines).toBeNull();
  });
});

describe('S0.1 · 基线计数', () => {
  it('逐条覆盖授权输入，并按去重来源区分命中、可见和排除', async () => {
    const x = await replay('existing', undefined, { exclude: 'q2' });
    expect(x.totals).toMatchObject({ raw: 9, candidates: 8, hits: 4, visible: 3, cards: 8, singles: 7, lines: 1 });
    expect(x.reasons).toEqual({ visible: 3, risk: 1, excluded: 1, subject: 2, topic: 2 });
    for (const row of x.rows) expect(x.cards[row.card]).toContain(row.id);
  });
  it('空数据与读取错误分开，完全无权的数据与空输入不可区分', async () => {
    const empty = await replay('existing', []);
    expect(empty.status).toBe('empty');
    expect(await replay('existing', [4], { denied: [4] })).toEqual(empty);
    const failed = await replay('existing', [1], { readFailure: true });
    expect(failed.status).toBe('read-error');
    expect(failed.totals.visible).toBeNull();
  });
  it('逐场区分已给定的分组和自动归属，归线结果不能偷看未来', async () => {
    const frames = await series('existing');
    expect(frames[0].scopeState).toBe('preset');
    expect(frames[7].scopeState).toBe('suggested');
    expect(frames[0].lines).toEqual([['d1']]);
    expect(frames[1].lines).toEqual([['d1', 'q2']]);
    expect(frames[2].checks.find((c) => c.target === 'storyline')?.pass).toBe(false);
  });
});
