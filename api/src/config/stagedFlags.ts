// config/stagedFlags.ts — 会议分析 staged 流程的开关（集中读环境变量，见 ADR-007 §1.1 棘轮）

/** G6.2 纪要对账：默认开；MN_STAGED_SUMMARY=0 关闭（只分析逐字稿，回到 G6.1 行为） */
export function summaryReconcileEnabled(): boolean {
  return process.env.MN_STAGED_SUMMARY !== '0';
}
