import type { LanguageInput } from '../../../src/modules/meeting-notes/scope/projectLanguage.js';

type Doc = LanguageInput['docs'][number];

// Each fixture gets fresh mutable evidence. Keep a foreign meeting's own workspace.
export function sampleHistory(
  workspace: string,
  docs: Doc[],
  version: (doc: Doc) => { runId: string; at: string } = d => ({ runId: d.id, at: d.when }),
) {
  const runs = docs.map(d => ({
    workspace: d.workspace,
    meeting: d.id,
    first: true,
    last: true,
    ...version(d),
  }));
  return {
    workspace,
    docs,
    runs,
    finished: new Map(runs.map(r => [r.meeting, r.at])),
    deny: new Set<string>(),
    subjects: [],
    anchors: [],
  };
}
