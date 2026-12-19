import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { meetingHeading } from '../../../src/modules/meeting-notes/scope/subjectGrowth.js';
import type { BusinessScope } from '../../../src/modules/meeting-notes/scope/businessScope.js';

type Doc = { workspace: string; id: string; when: string; family?: string; title: string; text: string };
export type IntakeCohort = {
  workspace: string;
  docs: Doc[];
  catalog: (BusinessScope & { workspace: string; createdAt?: string })[];
  refs: { meetingId: string; scopeId: string; kind: string; boundAt?: string }[];
  triggered: ReadonlySet<string>;
  deny: ReadonlySet<string>;
};
type Encoder = (texts: string[]) => Promise<number[][][]>;
const clean = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .trim();
const compact = (s: string) => s.replace(/[\s\p{P}]/gu, '');
const unique = <T>(a: T[]) => [...new Set(a)];
const grams = (s: string) => Array.from(s.matchAll(/(?=([\p{L}]{2}))/gu), (m) => m[1]);

// A filename copied into the body must not make its own retrieval succeed.
// Include disjoint title-relevant passages from the full document, even beyond the preview.
function prepare(d: Doc) {
  const title = meetingHeading(clean(d.title));
  const body = clean(d.text)
    .split('\n')
    .filter((line) => compact(line) !== compact(title) && compact(line) !== compact(clean(d.title)))
    .join('\n')
    .trim();
  const keywords = new Set(grams(title));
  const pieces = unique(Array.from(body.matchAll(/[\s\S]{1,210}/gu), (m) => m[0].trim()).filter(Boolean)).map(
    (text) => ({ text, matches: unique(grams(text)).filter((t) => keywords.has(t)).length }),
  );
  const focus = pieces
    .filter((p) => p.matches > 0)
    .sort((a, b) => b.matches - a.matches)
    .slice(0, 3)
    .map((p) => p.text);
  return { title, body, focus };
}

function unit(v: number[]) {
  if (!v.length || !v.every(Number.isFinite)) throw Error('invalid embedding');
  const length = Math.sqrt(v.reduce((s, k) => s + k * k, 0));
  if (!length) throw Error('empty embedding');
  return v.map((k) => k / length);
}
function dot(a: number[], b: number[]) {
  if (a.length !== b.length) throw Error('inconsistent embedding size');
  let r = 0;
  for (let i = 0; i < a.length; i++) r += a[i] * b[i];
  return r;
}
function mean(vs: number[][]) {
  if (!vs.length) return [];
  return unit(vs[0].map((_, j) => vs.reduce((v, x) => v + x[j], 0)));
}

export async function prepareIntake(input: IntakeCohort, encode: Encoder) {
  const workspace = input.workspace;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs.filter((d) => d.workspace === workspace);
  if (new Set(docs.map((d) => d.id)).size !== docs.length) throw Error('duplicate meeting');
  const raw = docs.map(prepare);
  const originals = meetingFamilies(
    docs.map((d) => ({ id: d.id, text: clean(d.text) })),
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const families = meetingFamilies(
    docs.map((d, i) => ({ id: d.id, text: raw[i].body })),
    originals,
  );
  const texts = unique(raw.flatMap((x) => [x.title, x.body, ...x.focus]).filter(Boolean));
  const encoded = texts.length ? await encode(texts) : [];
  if (encoded.length !== texts.length) throw Error('incomplete intake retrieval');
  const byText = new Map(texts.map((text, i) => [text, encoded[i].map(unit)]));
  const rows = docs.map((d, i) => {
    const r = raw[i],
      title = mean(byText.get(r.title) ?? []),
      body = byText.get(r.body) ?? [];
    const focus = r.focus.flatMap((x) => byText.get(x) ?? []);
    return {
      id: d.id,
      when: d.when,
      family: families.get(d.id)!,
      title,
      passages: body,
      body: mean(body),
      focus: focus.length ? focus : body,
    };
  });
  // No corpus-wide fitting. Future meetings cannot affect the scores of any pair.
  const pairs = rows.map((a) =>
    rows.map((b) => {
      const scores = b.focus.map((x) => (a.title.length ? dot(a.title, x) : 0));
      return {
        cross: scores.length ? Math.max(...scores) : 0,
        body: a.body.length && b.body.length ? dot(a.body, b.body) : 0,
        heading: a.title.length && b.title.length ? dot(a.title, b.title) : 0,
      };
    }),
  );
  return { workspace, rows, pairs };
}

type Index = Awaited<ReturnType<typeof prepareIntake>>;

// Compare a local query against both the mean and the closest raw passage.
export function passageSimilarity(query: number[][], source: Index['rows'][number]) {
  if (!query.length || !source.body.length) return { quote: 0, passage: 0 };
  const v = mean(query.map(unit));
  return { quote: dot(v, source.body), passage: Math.max(...source.passages.map((p) => dot(v, p))) };
}
type Neighbour = {
  family: string;
  forward: number;
  reverse: number;
  heading: number;
  body: number;
  min: number;
};
function rank(list: Neighbour[], field: Exclude<keyof Neighbour, 'family'>) {
  const sorted = list.filter((r) => r[field] > 0).sort((a, b) => b[field] - a[field]);
  const first = sorted[0],
    second = sorted[1];
  if (!first || (second && Math.abs(first[field] - second[field]) < 1e-9)) return [];
  if (!second || (sorted[2] && Math.abs(second[field] - sorted[2][field]) < 1e-9)) return [first.family];
  return [first.family, second.family];
}

export function retrieveIntake(input: IntakeCohort, index: Index, first: boolean) {
  const { workspace } = input;
  if (!workspace || workspace !== index.workspace) throw Error('workspace mismatch');
  const byId = new Map(index.rows.map((r) => [r.id, r]));
  const active = new Map(
    input.catalog.filter((s) => s.workspace === workspace && s.status === 'active').map((s) => [s.id, s]),
  );
  return index.rows.map((q, i) => {
    const available = (at?: string) => !first || !!(q.when && at && at < q.when);
    const eligible = !first || !!(q.when && input.triggered.has(q.id));
    const sources = new Map<string, Neighbour>();
    for (let j = 0; j < index.rows.length && eligible; j++) {
      const other = index.rows[j];
      if (other.family === q.family || !available(other.when)) continue;
      const { body, heading, cross: forward } = index.pairs[i][j],
        reverse = index.pairs[j][i].cross;
      const min = Math.min(forward, reverse);
      const prev = sources.get(other.family);
      const best = (v: number, k?: number) => Math.max(v, k ?? 0);
      // A single rendition must support both directions in a reciprocal comparison.
      sources.set(other.family, {
        family: other.family,
        forward: best(forward, prev?.forward),
        reverse: best(reverse, prev?.reverse),
        min: best(min, prev?.min),
        body: best(body, prev?.body),
        heading: best(heading, prev?.heading),
      });
    }
    const list = [...sources.values()];
    const [body] = rank(list, 'body'),
      [heading] = rank(list, 'heading'),
      [forward] = rank(list, 'forward'),
      [reverse] = rank(list, 'reverse');
    const [lead, next] = rank(list, 'min');
    const top = lead ? sources.get(lead) : undefined;
    const mutual =
      top &&
      lead === forward &&
      lead === reverse &&
      index.rows.some(
        (other, j) =>
          other.family === lead &&
          available(other.when) &&
          index.pairs[i][j].cross === top.forward &&
          index.pairs[j][i].cross === top.reverse,
      )
        ? lead
        : undefined;
    // Freeze the winning families before consulting history. Missing labels and
    // rejected winners do not promote a weaker neighbour.
    const grouped = new Map<string, Set<string>>();
    for (const ref of input.refs) {
      const d = byId.get(ref.meetingId),
        scope = active.get(ref.scopeId);
      if (
        !d ||
        d.family === q.family ||
        !sources.has(d.family) ||
        !available(d.when) ||
        !available(ref.boundAt) ||
        !scope ||
        scope.kind !== ref.kind ||
        !available(scope.createdAt)
      )
        continue;
      const set = grouped.get(d.family) ?? new Set<string>();
      set.add(ref.scopeId);
      grouped.set(d.family, set);
    }
    const excluded = new Set<string>();
    for (const d of index.rows) {
      if (!available(d.when) || !grouped.has(d.family)) continue;
      for (const scope of grouped.get(d.family)!)
        if (input.deny.has(d.id + ':' + scope)) excluded.add(JSON.stringify([d.family, scope]));
    }
    const safe = (family: string, id: string) =>
      !input.deny.has(q.id + ':' + id) && !excluded.has(JSON.stringify([family, id]));
    function choices(family?: string) {
      if (!family) return [];
      const all = [...(grouped.get(family) ?? [])];
      const projects = all.filter((id) => active.get(id)?.kind === 'project');
      return all
        .filter((id) => {
          const s = active.get(id)!;
          if (s.kind === 'project' && projects.length !== 1) return false;
          if (s.kind === 'client' && all.filter((t) => active.get(t)?.kind === 'client').length !== 1)
            return false;
          return safe(family, id);
        })
        .sort();
    }
    const matches = (a?: string, b?: string) => choices(a).filter((s) => choices(b).includes(s));
    // Two multi-client meetings can single out a common party. A rejection
    // cannot turn a multi-way intersection into a unique positive choice.
    const clients =
      lead && next
        ? [...(grouped.get(lead) ?? [])].filter(
            (id) => active.get(id)?.kind === 'client' && grouped.get(next)?.has(id),
          )
        : [];
    const overlap =
      lead && next && clients.length === 1 && safe(lead, clients[0]) && safe(next, clients[0]) ? clients : [];
    const history = [...grouped.keys()].flatMap((k) =>
      choices(k).filter((id) => active.get(id)?.kind === 'project'),
    );
    const independent = matches(mutual, next);
    const agreement = matches(body, heading);
    return {
      meeting: q.id,
      witnesses: mutual ? [mutual, ...(next ? [next] : [])] : [],
      history,
      overlap,
      body: choices(body),
      heading: choices(heading),
      focus: choices(lead),
      reciprocal: choices(mutual),
      independent,
      agreement,
      corroborated: matches(lead, next),
      distinct: body !== heading ? agreement : [],
    };
  });
}
