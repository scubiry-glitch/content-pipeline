// Explicit offline experiment. Roll back the DB transaction before any local inference.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holdout, stageWindows, scanMeeting } from '../modules/meeting-notes/memory/relationReplay.js';
import { blindCase, scoreRelations, stablePairs } from '../modules/meeting-notes/memory/relationStudy.js';
import { judgeSelections } from '../modules/meeting-notes/memory/selectedFacts.js';
import type { Judgment } from '../modules/meeting-notes/memory/relationJudgment.js';
import { readFrames } from '../modules/meeting-notes/memory/read.js';
import type { DatabaseAdapter } from '../modules/meeting-notes/types.js';
import { withLocalReader } from './local-relation-reader.js';

export async function runLocalStudy(client: DatabaseAdapter, ws: string) {
  const input = await readFrames(client, ws, null);
  if (!input || input.truncated) throw Error('Incomplete snapshot');
  const frames = input.snapshot();
  await client.query('ROLLBACK');
  const samples = holdout(frames, ws).map((t) => blindCase(t.packet));
  const meetings = frames
    .filter((f) => f.events.some((e) => e.status === 'active'))
    .map((f) => ({ f, size: stageWindows(f).length }))
    .sort((a, b) => a.size - b.size)
    .slice(0, 3);
  return withLocalReader(async (ask) => {
    const answers = new Map<string, Judgment[] | null>();
    const reverse = new Map<string, Judgment[] | null>();
    let both = 0,
      stable = 0,
      comparable = 0;
    for (const s of samples) {
      const a = await judgeSelections(s.current, s.options, ask);
      const b = await judgeSelections(s.current, [...s.options].reverse(), ask);
      const pairs = stablePairs(s.options.length, a, b);
      answers.set(s.key, a);
      reverse.set(
        s.key,
        b?.map((x) => ({ ...x, target: x.target ? s.options.length + 1 - x.target : null })) ?? null,
      );
      if (pairs && a) {
        both++;
        stable += pairs.length;
        comparable += a.filter((v) => v.target).length;
      }
    }
    const full = [];
    for (const { f } of meetings) full.push(await scanMeeting(f, frames, ask));
    const directory = mkdtempSync(join(tmpdir(), 'adr008-g14-review-'));
    const save = (name: string, value: unknown) =>
      writeFileSync(join(directory, name), JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    save('blind.json', samples);
    save('readings.json', [...answers]);
    save('reverse.json', [...reverse]);
    return {
      directory,
      both,
      stable,
      comparable,
      first: scoreRelations(samples, new Map(), answers),
      reverse: scoreRelations(samples, new Map(), reverse),
      full,
    };
  });
}
