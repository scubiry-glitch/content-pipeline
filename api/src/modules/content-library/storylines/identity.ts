import { createHash } from 'node:crypto';

// 旧 route、agg 与人工线继续使用原键保存编辑和确认目标。显示身份不依赖标签、排序或 scope。
export function lineId(workspaceId: string, key: string) {
  return (
    'line:' +
    createHash('sha256')
      .update(JSON.stringify([workspaceId, key]))
      .digest('hex')
  );
}

type StoredKey = { id: string; topic_key: string; merged_into: string | null };
export function mergedLineKeys(rows: StoredKey[]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const aliases = new Map<string, string>();
  for (const row of rows) {
    if (!row.merged_into) continue;
    const seen = new Set([row.id]);
    let next = byId.get(row.merged_into);
    while (next?.merged_into && !seen.has(next.id)) {
      seen.add(next.id);
      next = byId.get(next.merged_into);
    }
    if (next && !next.merged_into) aliases.set(row.topic_key, next.topic_key);
  }
  return aliases;
}

type VisibleLine = { key: string; members: { origins: string[] }[] };
// 只允许从已过滤的投影返回结果；拆分后同一来源可指向多个可见子线。
export function resolveLine<T extends VisibleLine>(
  ws: string,
  lines: T[],
  ref: string,
  aliases: ReadonlyMap<string, string> = new Map(),
): { line: T; choices?: never } | { line?: never; choices: string[] } {
  const matches = (key: string) => key === ref || (ref.startsWith('line:') && lineId(ws, key) === ref);
  const exact = lines.find((l) => matches(l.key));
  if (exact) return { line: exact };
  const target =
    aliases.get(ref) ?? (ref.startsWith('line:') ? [...aliases].find(([k]) => matches(k))?.[1] : undefined);
  const merged = target && lines.find((l) => l.key === target);
  if (merged) return { line: merged };
  const candidates = lines.filter((l) => l.members.some((m) => m.origins.some((k) => matches(k) || k === target)));
  return candidates.length === 1 ? { line: candidates[0] } : { choices: candidates.map((l) => l.key).sort() };
}
