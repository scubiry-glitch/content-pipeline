// Explicit local run, separate from Vitest. Never mix authored answers with independent labels.
import { withLocalReader } from '../../src/scripts/local-relation-reader.js';
import { relationExamples } from './relationJudgment.js';
import {
  directReading,
  judgeFacts,
  type Judgment,
} from '../../src/modules/meeting-notes/memory/relationJudgment.js';
import { judgeSelections } from '../../src/modules/meeting-notes/memory/selectedFacts.js';
import { trialPrompt } from '../../src/modules/meeting-notes/memory/understanding.js';
import { scoreRelations } from '../../src/modules/meeting-notes/memory/relationStudy.js';
async function main() {
  const out = await withLocalReader(async (ask) => {
    const result = [];
    for (const full of [false, true]) {
      const cases = relationExamples(full);
      const refs = new Map(cases.map(({ ref }) => [ref.key, ref.rows])) as Parameters<
        typeof scoreRelations
      >[1];
      const quotes = new Map<string, Judgment[] | null>();
      const a = new Map<string, Judgment[] | null>(),
        b = new Map<string, Judgment[] | null>();
      const cost = { quotes: 0, charsQuotes: 0, direct: 0, staged: 0, charsDirect: 0, charsStaged: 0 };
      for (const [i, { sheet: s }] of cases.entries()) {
        const p = { current: s.current, options: s.options };
        const direct = async () => {
          cost.direct++;
          cost.charsDirect += JSON.stringify([trialPrompt, p]).length;
          a.set(s.key, directReading(p.current, p.options, await ask(trialPrompt, p)));
        };
        const staged = async () =>
          b.set(
            s.key,
            await judgeSelections(s.current, s.options, (prompt, data) => {
              cost.staged++;
              cost.charsStaged += JSON.stringify([prompt, data]).length;
              return ask(prompt, data);
            }),
          );
        const quoted = async () =>
          quotes.set(
            s.key,
            await judgeFacts(s.current, s.options, (prompt, data) => {
              cost.quotes++;
              cost.charsQuotes += JSON.stringify([prompt, data]).length;
              return ask(prompt, data);
            }),
          );
        const arms = [direct, staged, quoted];
        for (let j = 0; j < 3; j++) await arms[(i + j) % 3]();
      }
      const sheets = cases.map(({ sheet }) => sheet);
      result.push({
        full,
        cost,
        direct: scoreRelations(sheets, refs, a),
        quotes: scoreRelations(sheets, refs, quotes),
        staged: scoreRelations(sheets, refs, b),
      });
    }
    return result;
  });
  console.log(JSON.stringify(out));
}
main().catch(() => {
  console.error('离线对照未完成，请检查本地 MLX 环境。');
  process.exitCode = 1;
});
