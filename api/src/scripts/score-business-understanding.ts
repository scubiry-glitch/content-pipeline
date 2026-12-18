// Offline G12 scoring only. Never start a provider, infer missing labels or output business material.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  checkedTrial,
  consensus,
  scoreTrials,
  type Outputs,
} from '../modules/meeting-notes/memory/understanding.js';

function run() {
  const paths = process.argv.slice(2);
  if (paths.length !== 4 || paths[2] === paths[3]) throw Error('Missing independent inputs');
  const [frozen, predictions, one, two] = paths.map((path) =>
    z.array(z.unknown()).parse(JSON.parse(readFileSync(path, 'utf8'))),
  );
  const trials = frozen.map(checkedTrial);
  const outputs: Outputs = new Map();
  for (const row of predictions) {
    const [key, answers] = z.tuple([z.string().length(64), z.record(z.unknown())]).parse(row);
    if (outputs.has(key) || Object.keys(answers).sort().join(',') !== 'A,B,C') throw Error('Unpaired');
    outputs.set(key, { A: answers.A, B: answers.B, C: answers.C });
  }
  if (outputs.size !== trials.length) throw Error('Incomplete');
  const { agreed, missing, disputed } = consensus(trials, one, two);
  console.log(
    JSON.stringify({ agreed: agreed.size, missing, disputed, metrics: scoreTrials(trials, agreed, outputs) }),
  );
}
try {
  run();
} catch {
  console.error('无法评分。请核对冻结版本、三组输出和两份独立标注。');
  process.exitCode = 1;
}
