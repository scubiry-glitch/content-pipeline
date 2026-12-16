import { useState, type ReactNode } from 'react';

export function StorylinePages<T>({ label, items, size = 3, children }: {
  label: string;
  items: T[];
  size?: number;
  children: (items: T[], offset: number) => ReactNode;
}) {
  const [selected, setSelected] = useState(0);
  const pages = Math.ceil(items.length / size);
  const page = Math.min(selected, Math.max(0, pages - 1));
  const offset = page * size;
  return <>
    {children(items.slice(offset, offset + size), offset)}
    {pages > 1 && <div className="kb-analysis-pages">
      <button type="button" aria-label={label + '上一页'} disabled={!page} onClick={() => setSelected(page - 1)}>上一页</button>
      <span aria-live="polite">{offset + 1}–{Math.min(offset + size, items.length)} / {items.length}</span>
      <button type="button" aria-label={label + '下一页'} disabled={page + 1 >= pages} onClick={() => setSelected(page + 1)}>下一页</button>
    </div>}
  </>;
}
