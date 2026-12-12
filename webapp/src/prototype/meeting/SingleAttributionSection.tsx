import type { ANALYSIS, Participant } from './_fixtures';
import { presentationText } from './_apiAdapters';
import type { ResolvePositionOwner } from './_consensusAttribution';

type Props = { items: typeof ANALYSIS.consensus; person: (ref: string) => Participant };

export function SingleAttributionSection({ items, person }: Props) {
  if (!items.length) return null;
  return (
    <section aria-label="同一署名下的观点" style={{ gridColumn: '1 / -1' }}>
      <h3 style={{ fontSize: 13, fontWeight: 600, margin: '0 0 10px' }}>同一署名下的观点 · {items.length}</h3>
      {items.map(item => (
        <article key={item.id} style={{ borderTop: '1px solid var(--line-2)', padding: '10px 0' }}>
          <strong>{presentationText(item.text)}</strong>
          <div style={{ fontSize: 12, color: 'var(--ink-2)', marginTop: 4 }}>{person(item.sides[0].by[0]).name}</div>
          <ul style={{ margin: '8px 0 0', paddingLeft: 20 }}>
            {item.sides.map((side, index) => (
              <li key={index}>
                <span>{presentationText(side.stance)}</span>
                {side.reason && <div style={{ color: 'var(--ink-2)', fontSize: 12 }}>{presentationText(side.reason)}</div>}
              </li>
            ))}
          </ul>
        </article>
      ))}
    </section>
  );
}

export function UnverifiedAttributionSection({ items, person, resolve }: Props & { resolve: ResolvePositionOwner }) {
  if (!items.length) return null;
  return (
    <section aria-label="归属待核的观点" style={{ gridColumn: '1 / -1' }}>
      <h3 style={{ fontSize: 13, fontWeight: 600, margin: '0 0 8px' }}>归属待核的观点 · {items.length}</h3>
      <p style={{ fontSize: 12, color: 'var(--ink-2)' }}>立场归属不完整，尚不能据此确认双方分歧；转述按原标注保留。</p>
      {items.map(item => (
        <article key={item.id} style={{ borderTop: '1px solid var(--line-2)', padding: '10px 0' }}>
          <strong>{presentationText(item.text) || '待核观点'}</strong>
          {!item.sides.length && <div style={{ color: 'var(--ink-2)', marginTop: 8 }}>未记录可核对的立场</div>}
          <ul style={{ margin: '8px 0 0', paddingLeft: 20 }}>
            {item.sides.map((side, index) => {
              const owners = [...new Set(side.by.map(resolve).filter((ref): ref is string => Boolean(ref)))].map((ref): string => String(ref));
              const names = owners.map((ref: string) => person(ref).name).join('、');
              const incomplete = side.by.some(ref => !resolve(ref));
              return <li key={index}>
                <span>{presentationText(side.stance) || '未记录可核对的立场'}</span>
                <div style={{ color: 'var(--ink-2)', fontSize: 12 }}>{names || '发言归属待核'}{names && incomplete ? ' · 部分归属待核' : ''}</div>
                {side.reason && <div style={{ color: 'var(--ink-2)', fontSize: 12 }}>{presentationText(side.reason)}</div>}
              </li>;
            })}
          </ul>
        </article>
      ))}
    </section>
  );
}
