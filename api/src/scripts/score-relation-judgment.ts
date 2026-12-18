// Offline review only. No database, credentials, providers or excerpts in the output.
import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import { blindCase, pairedReview, scoreRelations } from '../modules/meeting-notes/memory/relationStudy.js';
import type { Judgment } from '../modules/meeting-notes/memory/relationJudgment.js';
function run() {
  const files = process.argv.slice(2);
  if (files.length !== 4) throw Error('Missing labels');
  const [a, b] = files.slice(2).map((p) => statSync(p));
  if (a.dev === b.dev && a.ino === b.ino) throw Error('Same file');
  const [blind, results, one, two] = files.map((p) =>
    z.array(z.unknown()).parse(JSON.parse(readFileSync(p, 'utf8'))),
  );
  const cases = blind.map((x) => {
    const s = blindCase(x as Parameters<typeof blindCase>[0]);
    if (s.key !== (x as { key: string }).key) throw Error('Changed');
    return s;
  });
  const predictions = new Map<string, Judgment[] | null>();
  for (const raw of results) {
    const [key, rows] = z.tuple([z.string(), z.array(z.unknown()).nullable()]).parse(raw);
    if (predictions.has(key)) throw Error('Duplicate');
    predictions.set(key, rows as Judgment[] | null);
  }
  if (predictions.size !== cases.length) throw Error('Missing answers');
  const { agreed, missing, disputed, uncertain } = pairedReview(cases, one, two);
  console.log(
    JSON.stringify({
      agreed: agreed.size,
      missing,
      disputed,
      uncertain,
      metrics: scoreRelations(cases, agreed, predictions),
    }),
  );
}
try {
  run();
} catch {
  console.error('无法评分。请核对冻结题、逐题输出和两份独立标注。');
  process.exitCode = 1;
}
