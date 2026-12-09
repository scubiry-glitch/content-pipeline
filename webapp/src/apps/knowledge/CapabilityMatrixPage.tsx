// webapp/src/apps/knowledge/CapabilityMatrixPage.tsx
// App 1 的项目和能力深链使用此预设（收敛为透视矩阵的能力预设）。
import { PivotPage } from './PivotPage';

export function CapabilityMatrixPage(props: { embedded?: boolean } = {}) {
  return <PivotPage preset="capability" embedded={props.embedded ?? false} />;
}
