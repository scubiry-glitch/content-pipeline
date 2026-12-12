import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { ScopeKindGroup } from './_scopeContext';
import './scope-picker.css';

interface PickerProps {
  groups: ScopeKindGroup[];
  selectedId: string;
  onSelect: (kindId: string, id: string) => void;
  onOpen?: () => void;
  heading?: string;
  meta?: string;
  unavailable?: boolean;
  loading?: boolean;
  failed?: boolean;
  retry?: () => void;
}

// 类别只控制弹层内的浏览。明确选择全库或某个分组后才改变页面。
export function ScopePicker({
  groups, selectedId, onSelect, onOpen, heading = '切换会议范围', meta, unavailable,
  loading, failed, retry,
}: PickerProps) {
  const current = groups.find(g => g.instances.some(i => i.id === selectedId));
  const selection = current?.instances.find(i => i.id === selectedId);
  const label = unavailable ? '范围不可用' : loading && selectedId ? '正在读取…' : selection?.label ?? '全库';
  const detail = unavailable ? '' : meta ?? selection?.meta;
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const open = category !== null;
  const active = groups.find(g => g.id === category);
  const showList = active && active.id !== 'all';
  const items = active?.instances ?? [];
  const needle = query.trim().toLocaleLowerCase();
  const visible = needle ? items.filter(i => i.label.toLocaleLowerCase().includes(needle)) : items;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const [placement, setPlacement] = useState<CSSProperties>({});

  function close(restoreFocus = true) {
    setCategory(null);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }
  function choose(kind: string, instance = '') {
    close();
    onSelect(kind, instance);
  }

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    function position() {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(350, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
      const below = window.innerHeight - rect.bottom;
      const up = below < 260 && rect.top > below;
      setPlacement({
        left, width, top: up ? undefined : rect.bottom + 7,
        bottom: up ? window.innerHeight - rect.top + 7 : undefined,
        maxHeight: Math.max(96, (up ? rect.top : below) - 20),
      });
    }
    position();
    panel.current?.querySelector<HTMLButtonElement>('button[aria-pressed=true]')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  return <div className="mn-picker" ref={root} onKeyDown={e => {
    if (open && e.key === 'Escape') { e.stopPropagation(); close(); }
  }}>
    <button type="button" className="mn-picker-trigger" ref={trigger} data-scope-trigger
      title={heading + ' · ' + label} aria-label={'会议范围，' + label}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => {
        if (open) return close();
        setQuery('');
        setCategory(current?.id ?? 'all');
        onOpen?.();
      }}>
      {!unavailable && <span className="mn-kind" data-kind={current?.kind ?? 'LIBRARY'}>{current?.kind ?? 'LIBRARY'}</span>}
      <strong>{label}</strong>
      {detail && <small>{detail}</small>}
      <ChevronDown size={13} aria-hidden />
    </button>
    {open && <div role="dialog" aria-label={heading} id={id} className="mn-picker-menu" ref={panel} style={placement}>
      <div className="mn-picker-heading">{heading}</div>
      <div className="mn-picker-grid">
        {groups.map(g => <button key={g.id} type="button" data-kind={g.kind} aria-label={g.label}
          aria-pressed={category === g.id} onClick={() => {
            if (g.id === 'all') return choose('all');
            setQuery('');
            setCategory(g.id);
          }}>
          <i aria-hidden />{g.label}<small aria-hidden>{g.kind}</small>
        </button>)}
      </div>
      {loading && <p role="status">正在读取分组…</p>}
      {failed && <p role="alert">部分分组读取失败。{retry && <button type="button" onClick={retry}>重试</button>}</p>}
      {showList && !loading && <div className="mn-picker-list" data-kind={active.kind}>
        {items.length > 7 && <label className="mn-picker-search">
          <Search size={14} aria-hidden />
          <input aria-label={'搜索' + active.label} placeholder={'搜索' + active.label} value={query}
            onChange={e => setQuery(e.target.value)} type="search" />
        </label>}
        {!visible.length && (!failed || needle) && <p role="status">{needle ? '没有匹配结果' : '暂无' + active.label + '分组'}</p>}
        {visible.map(item => <button type="button" key={item.id} aria-label={item.label}
          aria-pressed={selectedId === item.id} onClick={() => choose(active.id, item.id)}>
          <i aria-hidden /><span>{item.label}</span>{item.meta && <small>{item.meta}</small>}
          {selectedId === item.id && <Check size={15} aria-hidden />}
        </button>)}
      </div>}
    </div>}
  </div>;
}
