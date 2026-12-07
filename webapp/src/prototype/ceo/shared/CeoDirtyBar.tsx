// CEO 待刷新提示（ADR-005 G4.3 L4 dirty）
// - useCeoDirty(): 拉取当前 scope（GlobalScopeFilter 只选了 1 个 scope 时按 scope 过滤，否则全量）的 dirty 列表；
//   接口失败 → 空列表（徽章隐藏）。刷新后通过 window 事件通知所有订阅者重新拉取。
// - <CeoDirtyBadge room>：房间卡片上的「数据有更新，需刷新」小徽章。
// - <CeoDirtyBar />：房间页顶部条，列出本房间 dirty 生成项 + 每项「刷新」按钮
//   （复用 POST /ceo/runs/enqueue，内嵌 RunProgressPanel，完成后重新拉取 dirty）。

import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { fetchCeoDirty, enqueueCeoRefresh, type CeoDirtyItem } from '../../../api/ceoDirty';
import { useGlobalScope } from './GlobalScopeFilter';
import { RunProgressPanel } from './RunProgressPanel';

const DIRTY_CHANGED = 'ceo:l4-dirty-changed';
const TONE = '#E8A04B';

export function useCeoDirty(): { items: CeoDirtyItem[]; reload: () => void } {
  const { scopeIds } = useGlobalScope();
  const scopeId = scopeIds.length === 1 ? scopeIds[0] : null;
  const [items, setItems] = useState<CeoDirtyItem[]>([]);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchCeoDirty(scopeId)
      .then((xs) => { if (!cancelled) setItems(xs); })
      .catch(() => { if (!cancelled) setItems([]); });
    return () => { cancelled = true; };
  }, [scopeId, tick]);

  useEffect(() => {
    const h = () => setTick((t) => t + 1);
    window.addEventListener(DIRTY_CHANGED, h);
    return () => window.removeEventListener(DIRTY_CHANGED, h);
  }, []);

  const reload = useCallback(() => {
    window.dispatchEvent(new Event(DIRTY_CHANGED));
  }, []);

  return { items, reload };
}

export function CeoDirtyBadge({ room, items }: { room: string; items: CeoDirtyItem[] }) {
  const n = items.filter((i) => i.room === room).length;
  if (n === 0) return null;
  return (
    <span
      title={`${n} 个生成项的输入数据已变化，进入房间可刷新`}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 4,
        padding: '2px 8px', borderRadius: 10, fontSize: 10.5, fontFamily: 'var(--mono)',
        background: `${TONE}22`, color: TONE, border: `1px solid ${TONE}66`, whiteSpace: 'nowrap',
      }}
    >
      ● 数据有更新，需刷新{n > 1 ? ` ×${n}` : ''}
    </span>
  );
}

function roomFromPath(pathname: string): string | null {
  const m = pathname.match(/^\/ceo\/internal\/ceo\/([^/?#]+)/);
  return m ? m[1] : null;
}

function DirtyRow({ item, onDone }: { item: CeoDirtyItem; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setRunId(await enqueueCeoRefresh(item));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 0', borderTop: `1px dashed ${TONE}33` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11.5 }}>
        <span style={{ fontFamily: 'var(--mono)', color: TONE }}>{item.axis}</span>
        <span style={{ opacity: 0.7 }}>
          {item.dirtyAt ? `更新于 ${item.dirtyAt.slice(0, 16).replace('T', ' ')}` : ''}
          {item.markCount > 1 ? ` · ${item.markCount} 次变更` : ''}
          {item.reason ? ` · ${item.reason}` : ''}
        </span>
        <button
          onClick={refresh}
          disabled={busy}
          style={{
            marginLeft: 'auto', padding: '3px 10px', fontSize: 11, fontFamily: 'var(--mono)', borderRadius: 4,
            background: busy ? 'rgba(180,180,180,0.15)' : `${TONE}18`, color: busy ? 'rgba(180,180,180,0.8)' : TONE,
            border: `1px solid ${TONE}66`, cursor: busy ? 'wait' : 'pointer',
          }}
        >
          {busy ? (runId ? '⏳ 生成中…' : '⏳ 入队中…') : '↻ 刷新'}
        </button>
      </div>
      {error && <div style={{ fontSize: 11, color: '#FFB89A', fontFamily: 'var(--mono)' }}>⚠ {error}</div>}
      {runId && (
        <RunProgressPanel
          runId={runId}
          tone={TONE}
          onCompleted={(run) => {
            setBusy(false);
            if (run.state !== 'succeeded') setError(`生成${run.state === 'failed' ? '失败' : '未完成'}${run.error_message ? `：${run.error_message}` : ''}`);
            onDone();
          }}
        />
      )}
    </div>
  );
}

/** 房间页顶部：本房间的待刷新生成项（非房间页不渲染） */
export function CeoDirtyBar() {
  const { pathname } = useLocation();
  const room = roomFromPath(pathname);
  const { items, reload } = useCeoDirty();
  const [open, setOpen] = useState(false);
  if (!room) return null;
  const mine = items.filter((i) => i.room === room);
  if (mine.length === 0) return null;

  return (
    <div
      style={{
        margin: '8px 16px 0', padding: '6px 12px', borderRadius: 6,
        background: `${TONE}12`, border: `1px solid ${TONE}55`, color: 'inherit',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 12 }}>
        <span style={{ color: TONE, fontWeight: 600 }}>● 数据有更新，需刷新</span>
        <span style={{ opacity: 0.7 }}>本房间 {mine.length} 个生成项的输入（会议关系）已变化</span>
        <button
          onClick={() => setOpen((o) => !o)}
          style={{ marginLeft: 'auto', background: 'none', border: 'none', color: TONE, cursor: 'pointer', fontSize: 11.5, fontFamily: 'var(--mono)' }}
        >
          {open ? '收起' : '查看 / 刷新'}
        </button>
      </div>
      {open && (
        <div style={{ marginTop: 4 }}>
          {mine.map((it) => (
            <DirtyRow key={`${it.axis}|${it.scopeId ?? ''}`} item={it} onDone={reload} />
          ))}
        </div>
      )}
    </div>
  );
}
