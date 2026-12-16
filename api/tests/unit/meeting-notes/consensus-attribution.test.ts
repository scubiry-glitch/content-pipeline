import { projectConsensusAuthors } from '../../../src/modules/meeting-notes/l3/consensusDisplayAuthors.js';
import { describe, expect, it } from 'vitest';
import { makeLaneResolver } from '../../../../webapp/src/prototype/meeting/_participantRefs.js';
import { partitionConsensus } from '../../../../webapp/src/prototype/meeting/_consensusAttribution.js';
import { adaptApiAnalysis, adaptAxisConsensus } from '../../../../webapp/src/prototype/meeting/_apiAdapters.js';

const roster = [{ id: 'one', name: '甲', rawLabel: '录音甲' }, { id: 'two', name: '乙' }];
const resolve = makeLaneResolver(roster, {}, {});
const row = (id: string, ...sides: string[][]) => ({
  id, kind: 'divergence', sides: sides.map((by, index) => ({ by, stance: '主张' + index })),
});

describe('consensus view attribution', () => {
  it('shows two sides mapped to one participant together while preserving the original sides', () => {
    const comparison = row('option', ['one'], ['录音甲']);
    const disagreement = row('debate', ['one'], ['two']);
    const agreement = { ...row('agreement', ['one']), kind: 'consensus' };
    const mixed = row('several', ['one', 'two'], ['one']);
    expect(partitionConsensus([disagreement, comparison, agreement, mixed], resolve)).toEqual({
      agreements: [agreement], divergences: [disagreement], singleAttribution: [comparison], unverifiedAttribution: [mixed],
    });
  });

  it('keeps incomplete, reported and ambiguous positions in review without counting them as a disagreement', () => {
    const rows = [row('empty'), row('single', ['one']), row('missing', ['one'], []),
      row('third party', ['one'], ['受访方（转述）']), row('unresolved', ['匿名'], ['匿名']),
      row('partly known', ['one', '无署名'], ['one']), row('no ref', [''], [''])];
    const result = partitionConsensus(rows, resolve);
    expect(result.divergences).toEqual([]);
    expect(result.singleAttribution).toEqual([]);
    expect(result.unverifiedAttribution).toEqual(rows);
  });

  it('requires each side to resolve under the active roster and honours a rejected source label', () => {
    const rows = [row('other meeting', ['three'], ['three']), row('rejected', ['录音甲'], ['one'])];
    const reviewed = makeLaneResolver(roster, {}, { '录音甲': { reviewed: false, canonicalName: null, rejected: true } });
    expect(partitionConsensus(rows, reviewed).singleAttribution).toEqual([]);
    expect(partitionConsensus(rows, reviewed).unverifiedAttribution).toEqual(rows);
  });

  it('retains independently attributed groups without dropping or inventing positions', () => {
    const item = row('groups', ['one', 'two'], ['three']);
    const groupedResolve = makeLaneResolver([...roster, { id: 'three', name: '丙' }], {}, {});
    expect(partitionConsensus([item], groupedResolve).divergences).toEqual([item]);
  });

  it('keeps an empty position or malformed legacy attribution available for review', () => {
    const valid = { by: ['one'], stance: '甲方案' };
    const rows = [
      { kind: 'divergence', sides: [valid, { by: ['one'], stance: '   ' }] },
      { kind: 'divergence', sides: [valid, { by: 'one', stance: '乙方案' }] },
      { kind: 'divergence', sides: [valid, null] },
    ];
    expect(partitionConsensus(rows, resolve).unverifiedAttribution).toEqual(rows);
  });

  it('renders both historical author fields and preserves incomplete sides with no confirmed authors', () => {
    const sides = [{ stance: '甲方案', by_ids: ['one'] }, { stance: '乙方案', by: ['two'], by_ids: ['one'] },
      { stance: '待查', by: ['two', null] }, null];
    const a = adaptApiAnalysis({ sections: [{ id: 'consensus', body: [{ id: 'd', kind: 'divergence', sides }] }] });
    expect(a.consensus[0].sides.map(s => s.by)).toEqual([['one'], ['two'], [], []]);
    expect(partitionConsensus(a.consensus, resolve).singleAttribution).toEqual([]);
  });
  const axis = { ...row('sql-id', [], []), text: '讨论方案', can_project_authors: true };
  const stored = { ...row('D1', ['安居方'], ['录音甲']), text: axis.text };

  it('restores documented side labels only for a unique matching generated card, preserving native IDs', () => {
    const [display] = projectConsensusAuthors([axis], [stored]);
    expect(display.sides.map((s: any) => s.by)).toEqual([[], []]);
    expect(display).not.toHaveProperty('can_project_authors');
    expect(adaptAxisConsensus(display).sides.map((s: any) => s.by)).toEqual([['安居方'], ['录音甲']]);
    expect(axis.sides[0]).not.toHaveProperty('display_by');
  });

  it('keeps item supporters separate from the documented authors of each side', () => {
    const [display] = projectConsensusAuthors([{ ...axis, supported_by: [] }], [{ ...stored, supportedBy: ['项目组'] }]);
    expect(display.supported_by).toEqual([]);
    const result = adaptAxisConsensus(display);
    expect(result.supportedBy).toEqual(['项目组']);
    expect(result.sides.map((s: any) => s.by)).toEqual([['安居方'], ['录音甲']]);
  });

  it('leaves competing versions, manual cards and missing evidence alone', () => {
    const compute = (rows: any[], from: any[]) =>
      projectConsensusAuthors(rows, from).some(r => r.sides.some((s: any) => s.display_by));
    expect(compute([axis, { ...axis, id: 'another' }], [stored])).toBe(false);
    expect(compute([axis], [stored, { ...stored, id: 'D2' }])).toBe(false);
    expect(compute([{ ...axis, can_project_authors: false }], [stored])).toBe(false);
    expect(compute([axis], [{ ...stored, manualOverride: true }])).toBe(false);
    expect(compute([axis], [{ ...stored, sides: [...stored.sides].reverse() }])).toBe(false);
    expect(compute([axis], [{ ...stored, sides: [{ ...stored.sides[0], reason: '新依据' }, stored.sides[1]] }])).toBe(false);
    expect(compute([{ ...axis, ...row(axis.id, ['existing'], []) }], [stored])).toBe(false);
    expect(compute([axis], [{ ...stored, ...row(stored.id, [], ['对方']) }])).toBe(false);
    expect(compute([{ ...axis, supported_by: ['native'] }], [stored])).toBe(false);
    expect(compute([axis], [{ ...stored, supportedBy: 'malformed' }])).toBe(false);
  });
});
