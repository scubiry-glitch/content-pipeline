import { useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowUp, ChevronDown, ListTree } from 'lucide-react';
import { useIsMobile } from '../../shared/useIsMobile';
import type { BoardData } from './StorylineBoard';

type Entry = { key: string; title: string; count: number; stalled?: boolean };

export function useExecutionIndex(data: BoardData, enabled: boolean, decisions: number, critical: number) {
  const prefix = useId();
  const targets = useRef(new Map<string, HTMLElement>());
  const visible = enabled && data.items.length > 0 &&
    (data.items.length > 1 || data.unassigned.length > 0 || !!data.profiles?.length);
  const id = (key: string) => prefix + '-' + key;
  const target = (key: string) => visible ? {
    id: id(key), tabIndex: -1,
    ref: (node: HTMLElement | null) => {
      if (node) targets.current.set(key, node);
      else targets.current.delete(key);
    },
  } : {};

  const nav = visible && (
    <ExecutionIndex data={data} decisions={decisions} critical={critical} targets={targets.current} id={id} />
  );
  return { nav, target };
}

// 滚动只更新目录，避免每次切换高亮都重新渲染整页证据。
function ExecutionIndex({ data, decisions, critical, targets, id }: {
  data: BoardData;
  decisions: number;
  critical: number;
  targets: Map<string, HTMLElement>;
  id: (key: string) => string;
}) {
  const [params] = useSearchParams();
  const mobile = useIsMobile(860);
  const navRef = useRef<HTMLElement>(null);
  const jumpY = useRef<number | null>(null);
  const current = params.get('line');
  const first = data.items.find(line => line.lineId === current || line.key === current);
  const [active, setActive] = useState(first ? 'line-' + first.lineId : '');
  const items: Entry[] = data.items.map(line => ({
    key: 'line-' + line.lineId, title: line.label, count: line.attention.length, stalled: line.stalled,
  }));
  const extras: Entry[] = [];
  if (decisions) extras.push({ key: 'decisions', title: '未归线决策与行动', count: decisions });
  if (critical) extras.push({ key: 'attention', title: '风险、问题与行动', count: critical });
  if (data.profiles?.length) extras.push({ key: 'roles', title: '主体与角色变化', count: data.profiles.length });
  if (data.unassigned.length) extras.push({ key: 'unassigned', title: '全部未归线证据', count: data.unassigned.length });
  const entries = [...items, ...extras];
  const selected = entries.find(entry => entry.key === active) ?? items[0];
  const scrollPane = () => navRef.current?.closest<HTMLElement>('.ceo-world-content');
  const scrollY = () => scrollPane()?.scrollTop ?? window.scrollY;
  function top() {
    jumpY.current = null;
    setActive('');
    navRef.current?.closest('.exec-board')?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
    (scrollPane() ?? window).scrollTo({ top: 0, behavior: 'instant' });
  }

  function jump(key: string) {
    if (key === 'top') return top();
    const node = targets.get(key);
    if (!node) return;
    if (node.tagName === 'DETAILS') (node as HTMLDetailsElement).open = true;
    setActive(key);
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'start', behavior: 'instant' });
    // 靠近页尾时无法顶对齐，保留点击项直到用户再次滚动。
    if (typeof window !== 'undefined') jumpY.current = scrollY();
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let frame = 0;
    function sync() {
      frame = 0;
      if (scrollY() === jumpY.current) return;
      jumpY.current = null;
      const top = mobile ? 140 : 100;
      let last: string | undefined;
      for (const [key, node] of targets) {
        const rect = node.getBoundingClientRect();
        if (rect.top <= top) last = key;
        else break;
      }
      setActive(last ?? '');
    }
    const onScroll = () => { if (!frame) frame = window.requestAnimationFrame(sync); };
    const host = scrollPane() ?? window;
    host.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      host.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [targets, mobile]);

  useEffect(() => {
    const rail = navRef.current;
    const row = rail?.querySelector<HTMLElement>('[aria-current]');
    if (!rail || !row) return;
    const offset = row.offsetTop;
    if (offset < rail.scrollTop) rail.scrollTop = offset;
    else if (offset + row.offsetHeight > rail.scrollTop + rail.clientHeight)
      rail.scrollTop = offset + row.offsetHeight - rail.clientHeight;
  }, [selected?.key, mobile]);

  function button(entry: Entry) {
    return (
      <button type="button" key={entry.key} title={entry.title} aria-controls={id(entry.key)}
        aria-current={selected.key === entry.key ? 'location' : undefined} onClick={() => jump(entry.key)}>
        <span>{entry.title}</span>
        {entry.stalled && <small>停滞</small>}
        <span className="exec-count" data-attention={entry.key.startsWith('line-') && entry.count > 0}>
          {entry.count}
        </span>
      </button>
    );
  }

  return (
    <nav className="exec-index" ref={navRef} aria-label="执行跟踪目录">
      {mobile ? (
        <label>
          <ListTree size={17} aria-hidden />
          <select aria-label="定位到本页内容" value={selected.key} onChange={event => jump(event.target.value)}>
            <option value="top">返回页首 · 筛选与翻页</option>
            {entries.map(entry => <option key={entry.key} value={entry.key}>
              {entry.title}{entry.key.startsWith('line-') && entry.count > 0 ? ` · ${entry.count} 项需跟进` : ''}
            </option>)}
          </select>
          <ChevronDown size={15} aria-hidden />
        </label>
      ) : (
        <>
          <h3>本页故事线 <span>需跟进</span></h3>
          {items.map(button)}
          {!!extras.length && <h3>其他事项</h3>}
          {extras.map(button)}
          <button type="button" className="exec-top" onClick={top}><ArrowUp size={14} aria-hidden />返回页首</button>
        </>
      )}
    </nav>
  );
}
