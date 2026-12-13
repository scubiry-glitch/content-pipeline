import type { Run } from './store.js';

/** A snapshot may contain hundreds of unused items. Count the IDs actually cited in the publication. */
export function citationSummary(run: Run, result = run.result): string {
  if (run.kind === 'study') return '';
  const items = run.kind === 'topics' ? result.topics ?? [] : [
    ...(result.keyData ?? []),
    ...(result.sections ?? []).flatMap((section: {items: unknown[]}) => section.items ?? []),
    ...(result.insights ?? []),
  ];
  const ids = new Set<string>();
  for (const item of items) {
    for (const id of item.evidenceIds ?? [item.evidenceId]) if (id) ids.add(id);
  }
  if (!ids.size) return '';
  const evidence = new Map(run.input.evidence?.map(e => [e.id, e]));
  let missing = 0, pending = 0, internal = 0;
  for (const id of ids) {
    const e = evidence.get(id);
    if (!e) missing++;
    else {
      if (e.verification === 'pending') pending++;
      if (e.sourceId === null) internal++;
    }
  }
  return [
    '引用 ' + ids.size + ' 条',
    internal ? '内部 ' + internal + ' 条' : '',
    '待核验 ' + pending + ' 条',
    missing ? '缺失 ' + missing + ' 条' : '',
  ].filter(Boolean).join(' · ');
}
