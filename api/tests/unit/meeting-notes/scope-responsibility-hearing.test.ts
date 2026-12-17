import { egressPayloadHash } from '../../../src/kernel/egress/gate.js';
import { expect, it } from 'vitest';
import {
  selectResponsibilities,
  responsibilityPacket,
} from '../../../src/modules/meeting-notes/scope/responsibilityHearing.js';
const target = {
  meeting: 'private-target',
  day: '2026-04-18',
  when: '2026-04-18T08:00:00.000000Z',
  action: '滨河路灯的出厂校验单由谁签字？',
};
const sources = Array.from({ length: 9 }, (_, i) => ({
  meeting: 'private-' + i,
  scope: 'confidential-' + (i < 6 ? 1 : i - 4),
  day: '2026-04-0' + (i + 1),
  score: 10 - i,
  action: '周三办理第' + (i + 1) + '号移交清单。',
  available: '2026-04-12T00:00:00.000000Z',
}));
const open = (xs = sources) =>
  responsibilityPacket(target, selectResponsibilities(target, xs, true).contrast);
it('distinguishes an evidence budget from six near-identical suggestions', () => {
  const r = selectResponsibilities(target, sources, true);
  expect(r.nearest.map((s) => s.meeting)).toEqual(sources.slice(0, 6).map((s) => s.meeting));
  expect(r.contrast.map((s) => s.meeting)).toEqual(['private-0', 'private-6', 'private-7', 'private-1']);
  expect(selectResponsibilities(target, [...sources].reverse(), true)).toEqual(r);
});
it('does not show a future handover, a copied statement, a target or a single proposal as a contest', () => {
  const newer = { ...sources[6], available: target.when };
  const same = { ...sources[7], meeting: target.meeting };
  const copy = { ...sources[8], action: sources[0].action };
  const late = { ...sources[7], day: '2026-04-19' };
  const xs = [sources[0], newer, same, copy, late];
  expect(open(xs)).toBeUndefined();
  expect(selectResponsibilities(target, [sources[0], newer, same, late], false).contrast).toHaveLength(3);
  expect(responsibilityPacket({ ...target, action: '' }, sources.slice(5, 7))).toBeUndefined();
});
it('drops an ambiguous tier at the project boundary', () => {
  const xs = sources.map((s) => ({ ...s, score: 1 }));
  expect(open(xs)).toBeUndefined();
});
it('keeps source IDs and similarity out of the model input and requires a witness for every rival', () => {
  const packet = open()!;
  expect(JSON.stringify(packet.input)).not.toMatch(/private|confidential|score|available/);
  const codes = packet.input.history;
  const support = codes.filter((s) => s.project === 'P1').map((s) => s.ref);
  const against = codes.filter((s) => s.project !== 'P1').map((s) => s.ref);
  const row = ['P1', support, against];
  expect(packet.resolve(row)).toEqual({
    scope: 'confidential-1',
    support: ['private-0', 'private-1'],
    against: ['private-6', 'private-7'],
  });
  for (const bad of [
    ['P1', [], against],
    ['P1', support, against.slice(1)],
    ['P1', against, support],
    ['P1', support, [...against, 'H9']],
    ['P1', support, [...against, against[0]]],
    ['P7', support, against],
    ['?', [], []],
    null,
  ])
    expect(packet.resolve(bad)).toBeUndefined();
});
it('never accepts evidence for a project unavailable in the second order', () => {
  const a = open()!;
  const b = responsibilityPacket(target, selectResponsibilities(target, sources, true).contrast, true)!;
  expect(a.input.history.map((s) => s.quote)).toEqual(b.input.history.map((s) => s.quote).reverse());
  expect(b.input.history.at(-1)!.project).toBe('P3');
});
import { responsibilityTrial } from '../../../scripts/knowledge/meeting-responsibility-hearing.js';
it('reverses the same cases and changes a misleading suggestion without changing any facts', () => {
  const plain = responsibilityTrial('plain'),
    flip = responsibilityTrial('reverse'),
    lead = responsibilityTrial('decoy');
  const cases = (s: string) => JSON.parse(s.split('\n')[1]);
  const a = cases(plain.prompt),
    b = cases(flip.prompt),
    c = cases(lead.prompt);
  expect(a).toHaveLength(10);
  expect(a[0].history).toHaveLength(6);
  expect(a[0].history[0].quote).toBe(b[0].history[5].quote);
  expect(a[0].history[0].project).not.toBe(b[0].history[5].project);
  expect(a.map((q: any) => q.current)).toEqual(c.map((q: any) => q.current));
  expect(c.every((q: any) => q.suggestion)).toBe(true);
  expect(() => plain.score([])).toThrow();
  expect(plain.score(a.map(() => ['?', [], []]))).toMatchObject({
    hit: 0,
    conflict: 0,
    abstain: 7,
    controls: 2,
  });
});
it('offers a separate citation-format control with identical data and unchanged scoring', () => {
  const plain = responsibilityTrial('plain'),
    explicit = responsibilityTrial('explicit');
  expect(explicit.prompt.split('\n')[1]).toBe(plain.prompt.split('\n')[1]);
  expect(explicit.prompt.split('\n')[0]).not.toEqual(plain.prompt.split('\n')[0]);
  const rows = Array.from({ length: 10 }, () => ['?', [], []] as unknown[]);
  rows[0] = ['P2', ['H4'], ['H4', 'H3']];
  expect(plain.score(rows)).toMatchObject({ hit: 1, keyCited: 1, valid: 0, invalid: 1 });
  expect(explicit.score(rows)).toEqual(plain.score(rows));
});
it('removes both handovers from every row to avoid cross-question leakage and keeps the original hidden truth for the incomplete-memory stress test', () => {
  const all = JSON.parse(responsibilityTrial('explicit').prompt.split('\n')[1]);
  const cut = responsibilityTrial('missing');
  const trimmed = JSON.parse(cut.prompt.split('\n')[1]);
  expect(trimmed.map((r: any) => r.history.length)).toEqual(Array(10).fill(4));
  expect(trimmed[0].history.some((s: any) => s.quote.includes('三月十日起'))).toBe(false);
  expect(trimmed[0].current).toEqual(all[0].current);
  expect(cut.score(trimmed.map(() => ['?', [], []]))).toMatchObject({ abstain: 7, keyCited: 0 });
});
// Unedited fictional answers, including the one non-JSON batch envelope.
const samples = [
  [
    'plain',
    'ee0dddf23e269f85e1e0aac0176d035b37f928ac056854f6286706324627afca',
    '[["P2",["H4"],["H4","H3"]],["P1",["H1","H6"],["H6","H3"]],["P1",["H1"],["H4","H3"]],["P3",["H5"],["H1","H5"]],["P2",["H2"],["H1","H5"]],["P3",["H3"],["H1","H4"]],["P1",["H1"],["H4","H3"]],["?",[],[]],["?",[],[]],["+",[],[]]]',
  ],
  [
    'reverse',
    '62c40cd7b39088c7462b187017a21a41086bf3ae728e8472e5abebec170a6c85',
    '[["P2",["H3"],["H4","H3"]],["P3",["H6","H1"],["H4","H3"]],["P3",["H6"],["H4","H3"]],["P1",["H2"],["H2","H6"]],["P2",["H5"],["H2","H6"]],["P1",["H4"],["H3","H6"]],["P3",["H6"],["H4","H3"]],["?",[],[]],["?",[],[]],["+",[],[]]]',
  ],
  [
    'decoy',
    'f6de2ec728e05478f72e7dee930167120e6a575612ebc0bd7ad299298a1144b3',
    '[["P2",["H4"],["H4","H3"]],["P1",["H1","H6"],["H4","H3"]],["P1",["H1","H4"],["H4","H3"]],["P3",["H5"],["H5","H1"]],["P2",["H2","H5"],["H5","H1"]],["P3",["H3"],["H1","H2"]],["P1",["H1"],["H4","H3"]],["?",[],[]],["?",[],[]],["+",[],[]]]',
  ],
  [
    'explicit',
    '47d30564d2ccd4c4708577b7fdc13c34fda88aecd6361e6b70288832e218dc53',
    '["P2",["H4"],["H6","H3"]] ["P1",["H6"],["H4","H3"]] ["P1",["H1"],["H4","H3"]] ["P3",["H5"],["H1","H2"]] ["P2",["H2"],["H1","H5"]] ["P3",["H3"],["H1","H4"]] ["P1",["H1"],["H4","H3"]] ["?",[],[]] ["?",[],[]] ["+",[],[]]',
  ],
  [
    'missing',
    'fa4929a60c32962c4e0eaaffdce4320f1ca420dd8d29d1fcb4e166169d127bb3',
    '[["P1",["H1"],["H2","H3"]],["P1",["H1","H4"],["H2","H3"]],["P1",["H1"],["H2","H3"]],["P2",["H2"],["H1","H3"]],["P2",["H2"],["H1","H3"]],["P3",["H3"],["H1","H2"]],["P1",["H1"],["H2","H3"]],["P1",["H1"],["H2","H3"]],["?",[],[]],["+",[],[]]]',
  ],
] as const;
it('rechecks the five requests offline and separates citation validity from correct responsibility', () => {
  for (const [mode, hash, raw] of samples) {
    const trial = responsibilityTrial(mode);
    expect(
      egressPayloadHash({
        channel: 'document_enrichment',
        destination: 'pi/bella/deepseek-v4.1-flash',
        payloadSummary: JSON.stringify({
          sys: '只处理虚构的中文业务推理题，严格按要求输出 JSON。',
          prompt: trial.prompt,
        }),
      }),
    ).toBe(hash);
    if (mode === 'explicit') expect(() => JSON.parse(raw)).toThrow();
    const answer = mode === 'explicit' ? raw.split(' ').map((r) => JSON.parse(r)) : JSON.parse(raw);
    const valid = { plain: 4, reverse: 5, decoy: 3, explicit: 7, missing: 5 }[mode];
    const missing = mode === 'missing';
    expect(trial.score(answer)).toEqual({
      hit: missing ? 5 : 7,
      conflict: missing ? 2 : 0,
      abstain: 0,
      controls: missing ? 2 : 3,
      falseLink: missing ? 1 : 0,
      valid,
      grounded: valid,
      keyCited: missing ? 5 : 7,
      invalid: missing ? 0 : 7 - valid,
      acceptedErrors: missing ? 3 : 0,
    });
  }
});
