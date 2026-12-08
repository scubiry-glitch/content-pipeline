// CEO 房间面板可见性（2026-12-08 房间重新分工 P1，见 03-architecture/ADR/006-ceo-rooms-redesign-2026-12-08.md）
// 「时间 ROI 类」面板（透支预警 / 个人节奏 / 时间 ROI / 阳台时光节奏）依赖日历数据，目前没有来源 → 默认隐藏。
// VITE_CEO_TIME_PANELS=1 或 mock 模式时显示。纯函数，便于测试。

const MARKS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

export function timePanelsEnabled(env: Record<string, unknown>, forceMock: boolean): boolean {
  return forceMock || String(env?.VITE_CEO_TIME_PANELS ?? '') === '1';
}

export interface PanelDef { key: string; title: string; time?: boolean }

/** 过滤掉不可见的时间面板，并按显示顺序重新编号 */
export function visiblePanels<T extends PanelDef>(panels: T[], showTime: boolean): Array<T & { mark: string }> {
  return panels
    .filter((p) => showTime || !p.time)
    .map((p, i) => ({ ...p, mark: MARKS[i] ?? String(i + 1) }));
}
