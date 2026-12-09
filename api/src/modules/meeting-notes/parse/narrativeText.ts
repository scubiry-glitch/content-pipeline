/** Older runs stringified a decision object, sometimes an array of objects. */
export function isObjectPlaceholder(value: unknown): boolean {
  return typeof value === 'string'
    && /^\[object Object\](?:\s*[,，;；]\s*\[object Object\])*$/u.test(value.trim());
}

export function narrativeText(value: unknown): string {
  if (typeof value === 'string') return isObjectPlaceholder(value) ? '' : value.trim();
  if (Array.isArray(value) && value.every(line => typeof line === 'string' && !isObjectPlaceholder(line))) {
    return value.map(line => line.trim()).filter(Boolean).join('\n\n');
  }
  return '';
}

type MeetingDecision = { title?: unknown; is_current?: boolean; superseded_by_id?: string | null };

export function currentDecisionText(rows: readonly MeetingDecision[]): string {
  const titles = rows
    .filter(row => row && row.is_current !== false && !row.superseded_by_id)
    .map(row => narrativeText(row.title))
    .filter(Boolean);
  return [...new Set(titles)].join('\n\n');
}
