// 从 api 目录运行 pnpm exec tsx tests/helpers/reportStorylineReplay.ts [--json]
import { replay, series } from './storylineReplay.js';

async function report() {
  const empty = await series('empty');
  const existing = await series('existing');
  const corrections = {
    excluded: await replay('existing', undefined, { exclude: 'q2' }),
    rebound: await replay('existing', undefined, { outside: [1] }),
    withdrawn: await replay('existing', undefined, { withdrawn: ['q2'] }),
    readFailure: await replay('existing', undefined, { readFailure: true }),
  };
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ empty, existing, corrections }, null, 2));
    return;
  }
  for (const [mode, frames] of Object.entries({ empty, existing })) {
    console.log(mode);
    console.table(
      frames.map(({ totals, checks, scopeState }, i) => ({
        meeting: i + 1,
        ...totals,
        scopeState,
        missing: checks
          .filter((c) => !c.pass)
          .map((c) => c.target)
          .join(','),
      })),
    );
    const last = frames.at(-1)!;
    console.log({ reasons: last.reasons, mixed: last.mixed, fragmented: last.fragmented });
  }
}
void report();
