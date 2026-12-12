// config/meetingAsk.ts — P6.18「问」的 Claude CLI 参数（集中读环境变量，见 ADR-007 §1.1 棘轮）

export interface MeetingAskSettings {
  bin: string;
  model: string;
  timeoutMs: number;
  /** 本进程同时进行的追问上限，超出直接 429 */
  concurrency: number;
}

/** MN_ASK_MODEL（缺省沿用 CLAUDE_CLI_MODEL，再缺省 opus）/ MN_ASK_TIMEOUT_MS（180000）/ MN_ASK_CONCURRENCY（2） */
export function meetingAskSettings(env: NodeJS.ProcessEnv = process.env): MeetingAskSettings {
  const t = Number(env.MN_ASK_TIMEOUT_MS);
  const c = Number(env.MN_ASK_CONCURRENCY);
  return {
    bin: env.CLAUDE_CLI_BIN?.trim() || 'claude',
    model: env.MN_ASK_MODEL?.trim() || env.CLAUDE_CLI_MODEL?.trim() || 'opus',
    timeoutMs: Number.isFinite(t) && t > 0 ? t : 180_000,
    concurrency: Number.isFinite(c) && c >= 1 ? Math.floor(c) : 2,
  };
}
