/**
 * CEO 房间重新分工 P1：没有数据来源的「时间 ROI 类」面板默认隐藏
 * （webapp/.../rooms/_shared/roomPanels.ts）
 */
import { describe, it, expect } from 'vitest';
import { timePanelsEnabled, visiblePanels } from '../../../../webapp/src/prototype/ceo/internal/rooms/_shared/roomPanels.js';

describe('roomPanels', () => {
  it('时间面板：默认关；VITE_CEO_TIME_PANELS=1 或 mock 模式开', () => {
    expect(timePanelsEnabled({}, false)).toBe(false);
    expect(timePanelsEnabled({ VITE_CEO_TIME_PANELS: '1' }, false)).toBe(true);
    expect(timePanelsEnabled({ VITE_CEO_TIME_PANELS: '0' }, true)).toBe(true);
  });

  it('visiblePanels：过滤掉 time 面板后重新编号 ①②③…', () => {
    const panels = [
      { key: 'a', title: 'A' },
      { key: 'b', title: 'B', time: true },
      { key: 'c', title: 'C' },
    ];
    expect(visiblePanels(panels, false).map((p) => [p.key, p.mark])).toEqual([['a', '①'], ['c', '②']]);
    expect(visiblePanels(panels, true).map((p) => p.mark)).toEqual(['①', '②', '③']);
  });
});
