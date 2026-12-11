// Boardroom · ② 带什么清单（ADR-006 P6.12）
// 回答房间的问题「下次董事会我要带什么？」：一句结论、三个必答题、要对齐的口径、要交代的承诺、最可能被追问的一句。
// 直接拼口径审查（/consistency）+ 该交代的承诺（/promises?focus=board），不调模型，打开即最新；可一键复制成 markdown。

import { useEffect, useMemo, useState } from 'react';
import { EmptyHint } from '../_shared/DataState';
import { buildBringList, bringListMarkdown, type BringAudit, type BringPromise } from './boardroomText';

const PAPER = {
  background: 'linear-gradient(180deg, #F3ECDD 0%, #E8DDC2 100%)',
  color: '#1A1410',
  padding: '20px 24px',
  borderRadius: 4,
  fontFamily: 'var(--serif)',
  position: 'relative' as const,
  overflow: 'hidden' as const,
  borderTop: '3px solid #D4A84B',
};
const H = { fontFamily: 'var(--mono)', fontSize: 9.5, letterSpacing: '0.2em', color: '#7A5A1C', textTransform: 'uppercase' as const, margin: '14px 0 6px' };
const LI = { fontSize: 13, lineHeight: 1.6, margin: '3px 0' };

export function BringList() {
  const [audit, setAudit] = useState<BringAudit | null>(null);
  const [promises, setPromises] = useState<BringPromise[]>([]);
  const [promiseTotal, setPromiseTotal] = useState(0);
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading');
  const [copied, setCopied] = useState<'idle' | 'ok' | 'err'>('idle');

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch('/api/v1/ceo/boardroom/consistency').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/v1/ceo/boardroom/promises?focus=board').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([c, p]) => {
      if (cancelled) return;
      if (c === null && p === null) return setState('failed');
      setAudit((c?.audit as BringAudit | undefined) ?? null);
      const items = Array.isArray(p?.items) ? (p.items as BringPromise[]) : [];
      setPromises(items);
      setPromiseTotal(Number(p?.total ?? items.length));
      setState('ok');
    });
    return () => { cancelled = true; };
  }, []);

  const list = useMemo(() => buildBringList(audit, promises, promiseTotal), [audit, promises, promiseTotal]);

  if (state === 'loading') return <EmptyHint>加载…</EmptyHint>;
  if (state === 'failed') return <EmptyHint>读取失败，稍后重试</EmptyHint>;
  const empty = !list.headline && !list.questions.length && !list.mismatches.length && !list.promises.length;
  if (empty) return <EmptyHint>还没有可带的内容：先跑一次上面的口径审查，或在协调房间登记承诺。</EmptyHint>;

  async function copy() {
    try {
      await navigator.clipboard.writeText(bringListMarkdown(list));
      setCopied('ok');
    } catch {
      setCopied('err');
    }
  }

  return (
    <div style={PAPER}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 9.5, letterSpacing: '0.25em', color: 'rgba(26,20,16,0.55)', textTransform: 'uppercase', flex: 1 }}>
          下次董事会带什么 · {list.generatedAt ? `${new Date(list.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 审查` : '尚无审查'} · 承诺实时
        </div>
        <button
          type="button"
          onClick={copy}
          style={{ padding: '4px 10px', fontSize: 11.5, color: '#7A5A1C', background: 'transparent', border: '1px solid rgba(122,90,28,0.45)', borderRadius: 3, cursor: 'pointer' }}
        >
          {copied === 'ok' ? '已复制' : copied === 'err' ? '复制失败' : '复制为文本'}
        </button>
      </div>

      {list.headline && <div style={{ fontSize: 16.5, fontWeight: 600, lineHeight: 1.45, margin: '8px 0 2px' }}>{list.headline}</div>}

      {list.questions.length > 0 && <>
        <div style={H}>必须答得上的三个问题</div>
        <ol style={{ margin: 0, paddingLeft: 20 }}>{list.questions.map((q, i) => <li key={i} style={LI}>{q}</li>)}</ol>
      </>}

      {list.mismatches.length > 0 && <>
        <div style={H}>口径要对齐的地方</div>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {list.mismatches.map((m, i) => (
            <li key={i} style={LI}>
              <b>{m.topic}</b>：之前说「{m.saidBefore}」，<span style={{ color: '#A8451E' }}>现在「{m.realityNow}」</span>
            </li>
          ))}
        </ul>
      </>}

      {list.promises.length > 0 && <>
        <div style={H}>要交代的承诺</div>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {list.promises.map((p, i) => (
            <li key={i} style={LI}>
              {p.what}<span style={{ color: 'rgba(26,20,16,0.55)', fontSize: 12 }}>（{p.owner}{p.note ? ` · ${p.note}` : ''}）</span>
            </li>
          ))}
          {list.promisesMore > 0 && <li style={{ ...LI, color: 'rgba(26,20,16,0.55)' }}>另有 {list.promisesMore} 条，见下方「该向董事会交代的承诺」</li>}
        </ul>
      </>}

      {list.toughest && <>
        <div style={H}>最可能被追问的一句 · {list.toughest.director}</div>
        <div style={{ fontStyle: 'italic', fontSize: 13.5, lineHeight: 1.6, paddingLeft: 10, borderLeft: '3px solid rgba(168,69,30,0.5)' }}>“{list.toughest.quote}”</div>
      </>}
    </div>
  );
}
