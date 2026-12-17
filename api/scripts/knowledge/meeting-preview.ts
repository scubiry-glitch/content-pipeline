import {
  workIndex,
  transcriptWindows,
  type WorkInput,
} from '../../src/modules/meeting-notes/scope/stageWork.js';
import { openSelection, type PreviewMode } from '../../src/modules/meeting-notes/scope/workPreview.js';

type Packet = ReturnType<ReturnType<typeof workIndex>>;
type Encoder = (items: string[]) => Promise<number[][][]>;
type Link = { workspace: string; meeting: string; prior: string; target: string };
type Similarity = (a: number[][], b: number[][]) => number;

// Use an offline semantic selector as a control, with exactly the same cards as a model sees.
// It always ranks five if possible, and cannot tell whether the candidate pool has no answer.
export async function previewArms(
  input: WorkInput,
  packets: Packet[],
  encode: Encoder,
  similarity: Similarity,
) {
  if (packets.some((p) => p.workspace !== input.workspace)) throw Error('mixed workspace');
  const prepare = workIndex(input);
  const texts = new Map<string, number>();
  const index = (text: string) => {
    if (!texts.has(text)) texts.set(text, texts.size);
    return texts.get(text)!;
  };
  const batches = packets.map((p) => {
    const query = p.request.current.facts.map((f) => index([f.claim, f.quote].filter(Boolean).join(' ')));
    const menu = (mode: PreviewMode) =>
      p.preview(mode).map((x) => ({ code: x.code, pos: index(x.title + ' ' + x.work) }));
    return { query, p, prefix: menu('prefix'), spread: menu('spread') };
  });
  const vectors = texts.size ? await encode([...texts.keys()]) : [];
  const dims = new Set(vectors.flat().map((v) => v.length));
  if (vectors.length !== texts.size || dims.size > 1 || dims.has(0)) throw Error('invalid preview encoding');
  return batches.map(({ query, p, prefix, spread }) => {
    const target = query.flatMap((k) => vectors[k]);
    function select(menu: typeof prefix) {
      if (menu.length <= 5) return p;
      const ranked = menu
        .map((x) => ({ code: x.code, value: similarity(target, vectors[x.pos]) }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 5);
      const opened = openSelection(p.eligible, JSON.stringify(ranked.map((x) => x.code)));
      if (!opened) throw Error('invalid preview selection');
      return prepare(p.id, opened, p.first);
    }
    return { prefix: select(prefix), spread: select(spread) };
  });
}

// Search the complete transcript of the frozen candidates, never the reference quote.
// The selector receives no label. A separate control keeps the original five meetings.
export async function passageIndex(input: WorkInput, encode: Encoder, similarity: Similarity) {
  const prepare = workIndex(input);
  const positions = new Map<string, number>();
  function index(text: string) {
    if (!positions.has(text)) positions.set(text, positions.size);
    return positions.get(text)!;
  }
  const docs = input.docs.filter((d) => d.workspace === input.workspace);
  const pool = new Map(docs.map((d) => [d.id, transcriptWindows(d.text).map((w) => index(w.quote))]));
  const query = new Map(
    docs.map((d) => [
      d.id,
      prepare(d.id, [], true).request.current.facts.map((f) =>
        index([f.claim, f.quote].filter(Boolean).join(' ')),
      ),
    ]),
  );
  const vectors: number[][][] = [];
  const texts = [...positions.keys()];
  const dims = new Set<number>();
  for (let start = 0; start < texts.length; start += 5000) {
    const batch = texts.slice(start, start + 5000);
    const rows = await encode(batch);
    for (const row of rows) for (const v of row) dims.add(v.length);
    if (rows.length !== batch.length || dims.size > 1 || dims.has(0)) throw Error('invalid passage encoding');
    vectors.push(...rows);
  }
  return (p: Packet) => {
    if (p.workspace !== input.workspace || !query.has(p.id)) throw Error('mixed workspace');
    const target = query.get(p.id)!.flatMap((k) => vectors[k]);
    const menu = p.eligible.slice(0, 20).map((id) => {
      const ranked = pool
        .get(id)!
        .map((k, i) => ({ i, score: similarity(target, vectors[k]) }))
        .sort((a, b) => b.score - a.score);
      return { id, score: ranked[0].score, positions: ranked.slice(0, 10).map((r) => r.i) };
    });
    const selected = new Map(menu.map((m) => [m.id, m.positions]));
    const fixed = prepare(
      p.id,
      menu.map((m) => m.id),
      p.first,
      selected,
    );
    const layered = prepare(p.id, fixed.eligible, p.first, selected, 'supplement');
    const focus = prepare(
      p.id,
      menu
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
        .map((m) => m.id),
      p.first,
      selected,
    );
    return { fixed, focus, layered };
  };
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export function retention() {
  return { offered: 0, available: 0, visible: 0, kept: 0, gained: 0, lost: 0, missed: 0 };
}

// Compare the frozen, ordered sources before consulting reference edges.
// 'visible' requires the complete short statement, or the old verbatim quote.
export function auditSelection(
  counts: ReturnType<typeof retention>,
  joint: Packet,
  chosen: Packet,
  mode: PreviewMode,
  link: Link,
  quote?: string,
) {
  const rank = joint.eligible.indexOf(link.prior);
  if (rank < 0 || rank >= 20) return;
  counts.offered++;
  const excerpt = quote ? norm(quote) : '';
  const fact = joint
    .previewFacts(rank)
    .find(
      (f) => f.key === link.target || (f.kind === 'excerpt' && excerpt && norm(f.quote).includes(excerpt)),
    );
  if (!fact) return;
  counts.available++;
  const preview = norm(joint.preview(mode)[rank].work);
  const statement = norm(fact.claim);
  if ((statement && preview.includes(statement)) || (excerpt && preview.includes(excerpt))) counts.visible++;
  const selected = chosen.eligible.slice(0, 5).includes(link.prior);
  if (rank < 5) counts[selected ? 'kept' : 'lost']++;
  else counts[selected ? 'gained' : 'missed']++;
}
