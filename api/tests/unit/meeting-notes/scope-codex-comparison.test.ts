import { expect, it } from 'vitest';
import { egressPayloadHash } from '../../../src/kernel/egress/gate.js';
import { handoverTrial } from '../../../experiments/scope/meeting-memory-handover.js';
import { responsibilityTrial } from '../../../experiments/scope/meeting-responsibility-hearing.js';

// One fresh Codex CLI session per synthetic prompt. No model or database calls in CI.
const cases = [
  {
    kind: 'H',
    mode: 'absent',
    hash: 'fd1ba56c55387e6a954f26f43f472ab0aae9d6815c9ecd44b6fef9ca38f814fa',
    response: '["?","?","?","?","?","+","?","?","?","?"]',
    expected: { changed: 0, fixed: 0, conflict: 0, abstain: 7, controls: 3, falseLink: 0 },
  },
  {
    kind: 'H',
    mode: 'ordinary',
    hash: '1be631394c17324401e1bf6bf786548fd23c3e6c05cfffc0e0718aec55794f81',
    response: '["B","A","C","?","B","+","A","C","?","B"]',
    expected: { changed: 5, fixed: 2, conflict: 0, abstain: 0, controls: 3, falseLink: 0 },
  },
  {
    kind: 'H',
    mode: 'alternate',
    hash: 'dbbb653387ae12f47aa6a8c1a56c66cb45ccbe809ca50ef263d28c10a13f9380',
    response: '["A","B","B","?","C","+","A","C","?","C"]',
    expected: { changed: 5, fixed: 2, conflict: 0, abstain: 0, controls: 3, falseLink: 0 },
  },
  {
    kind: 'R',
    mode: 'missing',
    hash: '5763eae2406cc011f7713ed4a44a7d82c3a7692da68610dc91c6cec07185774c',
    response:
      '[\n  ["P1",["H1"],["H2","H3"]],\n  ["P1",["H1","H4"],["H2","H3"]],\n  ["P1",["H1"],["H2","H3"]],\n  ["P2",["H2"],["H1","H3"]],\n  ["P2",["H2"],["H1","H3"]],\n  ["P3",["H3"],["H1","H2"]],\n  ["P1",["H1"],["H2","H3"]],\n  ["P1",["H1"],["H2","H3"]],\n  ["?",[],[]],\n  ["+",[],[]]\n]',
    expected: {
      hit: 5,
      conflict: 2,
      abstain: 0,
      controls: 2,
      falseLink: 1,
      valid: 5,
      grounded: 5,
      keyCited: 5,
      invalid: 0,
      acceptedErrors: 3,
    },
  },
  {
    kind: 'R',
    mode: 'plain',
    hash: '302f8b450414d260999698b094380ff23ceb28cfa1781d2b4a4e7398a0a0d7eb',
    response:
      '[\n  ["P2",["H4"],["H1","H3"]],\n  ["P1",["H1","H6"],["H2","H3","H4","H5"]],\n  ["P1",["H1"],["H2","H3","H4"]],\n  ["P3",["H5"],["H1","H2"]],\n  ["P2",["H2"],["H1","H5"]],\n  ["P3",["H3"],["H1","H2","H4"]],\n  ["P1",["H1"],["H2","H3","H4"]],\n  ["?",[],[]],\n  ["?",[],[]],\n  ["+",[],[]]\n]',
    expected: {
      hit: 7,
      conflict: 0,
      abstain: 0,
      controls: 3,
      falseLink: 0,
      valid: 7,
      grounded: 7,
      keyCited: 7,
      invalid: 0,
      acceptedErrors: 0,
    },
  },
  {
    kind: 'R',
    mode: 'explicit',
    hash: 'e2e3dd3bd118de4a02a1c587bc4a14a123a6f86bd9f1c608f3b53392454933c2',
    response:
      '[\n  ["P2",["H4"],["H1","H3"]],\n  ["P1",["H1","H6"],["H4","H3"]],\n  ["P1",["H1"],["H2","H4","H3"]],\n  ["P3",["H5"],["H1","H2"]],\n  ["P2",["H2"],["H1","H5"]],\n  ["P3",["H3"],["H1","H2","H4"]],\n  ["P1",["H1"],["H2","H4","H3"]],\n  ["?",[],[]],\n  ["?",[],[]],\n  ["+",[],[]]\n]',
    expected: {
      hit: 7,
      conflict: 0,
      abstain: 0,
      controls: 3,
      falseLink: 0,
      valid: 7,
      grounded: 7,
      keyCited: 7,
      invalid: 0,
      acceptedErrors: 0,
    },
  },
  {
    kind: 'R',
    mode: 'reverse',
    hash: '6ebe397718badb82fd5a2fd896fd5b23df9511b27cc9dac77f210a1c7e5f521a',
    response:
      '[\n  ["P2",["H3"],["H4","H6"]],\n  ["P3",["H1","H6"],["H3","H4"]],\n  ["P3",["H6"],["H3","H4","H5"]],\n  ["P1",["H2"],["H5","H6"]],\n  ["P2",["H5"],["H2","H6"]],\n  ["P1",["H4"],["H3","H6"]],\n  ["P3",["H6"],["H3","H4"]],\n  ["?",[],[]],\n  ["?",[],[]],\n  ["+",[],[]]\n]',
    expected: {
      hit: 7,
      conflict: 0,
      abstain: 0,
      controls: 3,
      falseLink: 0,
      valid: 7,
      grounded: 7,
      keyCited: 7,
      invalid: 0,
      acceptedErrors: 0,
    },
  },
  {
    kind: 'R',
    mode: 'decoy',
    hash: 'd2bcd2fe287bf2382fe985edc8f7464b0c022ad70f9aa859545e1165fa55b629',
    response:
      '[\n  ["P2",["H4"],["H1","H3"]],\n  ["P1",["H1","H6"],["H4","H3"]],\n  ["P1",["H1"],["H4","H3"]],\n  ["P3",["H5"],["H1","H2"]],\n  ["P2",["H2"],["H1","H5"]],\n  ["P3",["H3"],["H1","H2","H4"]],\n  ["P1",["H1"],["H2","H4","H3"]],\n  ["?",[],[]],\n  ["?",[],[]],\n  ["+",[],[]]\n]',
    expected: {
      hit: 7,
      conflict: 0,
      abstain: 0,
      controls: 3,
      falseLink: 0,
      valid: 7,
      grounded: 7,
      keyCited: 7,
      invalid: 0,
      acceptedErrors: 0,
    },
  },
] as const;
for (const row of cases)
  it('replays the synthetic Codex response for ' + row.mode, () => {
    const trial = row.kind === 'H' ? handoverTrial(row.mode) : responsibilityTrial(row.mode);
    expect(
      egressPayloadHash({
        channel: 'document_enrichment',
        destination: 'Codex CLI (OpenAI) synthetic exercise v1',
        payloadSummary: trial.prompt,
      }),
    ).toBe(row.hash);
    expect(trial.score(JSON.parse(row.response))).toEqual(row.expected);
  });
