// axes/_counters.ts — 派生计数（ADR-005 §3 原则 2 / G0.2）
//
// times_raised / mention_count / reuse_count 的定义是「提起过它的不同会议数」。
// 会议 ID 集合存在 metadata[key]，计数 = 集合大小；同一场会议重跑不会再加 1。
//
// 历史行（还没有集合）的旧计数可能已被重跑放大，无法还原真实会议集合：
// 第一次触碰时把旧计数冻结到 metadata[`${key}_legacy_count`]，之后计数取
// max(集合大小, 冻结值)。这样既幂等，又不会让已展示的计数突然变小。

export interface AddMeetingOptions {
  /** 行上原有的计数（仅在 metadata 里还没有集合时生效） */
  legacyCount?: number | null;
  /** 行上已知的会议 ID（如 first/last_raised_meeting_id），仅在初始化集合时并入 */
  seed?: Array<string | null | undefined>;
}

export function addMeetingToSet(
  metadata: Record<string, unknown> | null | undefined,
  key: string,
  meetingId: string,
  opts: AddMeetingOptions = {},
): { metadata: Record<string, unknown>; count: number } {
  const meta: Record<string, unknown> = { ...(metadata ?? {}) };
  const legacyKey = `${key}_legacy_count`;
  const existing = meta[key];
  let ids: string[];
  if (Array.isArray(existing)) {
    ids = existing.map(String);
  } else {
    ids = [];
    for (const s of opts.seed ?? []) if (s) ids.push(String(s));
    const legacy = Number(opts.legacyCount);
    if (Number.isFinite(legacy) && legacy > 0) meta[legacyKey] = legacy;
  }
  if (meetingId) ids.push(String(meetingId));
  const set = Array.from(new Set(ids));
  meta[key] = set;
  const frozen = Number(meta[legacyKey]);
  const count = Math.max(set.length, Number.isFinite(frozen) ? frozen : 0);
  return { metadata: meta, count };
}
