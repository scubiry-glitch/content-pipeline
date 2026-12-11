import type { ANALYSIS, Participant } from './_fixtures';
import { presentationText } from './_apiAdapters';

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
