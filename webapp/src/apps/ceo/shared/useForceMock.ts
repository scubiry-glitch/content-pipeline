// CEO 侧 Mock 开关 —— 恒为 false。
//
// 历史上这里读取 `prototype/meeting/_mockToggle` 的全局开关（右下角圆点 / Alt+M /
// localStorage 键 `meeting-proto.forceMock`），真实用户可以自己把 CEO 房间切到演示数据，
// 且写路径不受开关约束（演示数据可被 POST 到真实接口）。
//
// 生产入口已从 `WorldShell` 移除，本模块让 21 个房间组件的 `forceMock` 分支保持死代码，
// 直到「删除演示数据与 forceMock 分支」goal 清理它们与 `rooms/**/_*Fixtures.ts`。
//
// 边界守卫：api/tests/unit/ceo/ceo-mock-boundary.test.ts

export function useForceMock(): boolean {
  return false;
}
