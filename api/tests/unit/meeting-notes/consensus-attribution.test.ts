import { describe, expect, it } from 'vitest';
import { makeLaneResolver } from '../../../../webapp/src/prototype/meeting/_participantRefs.js';
import { partitionConsensus } from '../../../../webapp/src/prototype/meeting/_consensusAttribution.js';
import { adaptApiAnalysis } from '../../../../webapp/src/prototype/meeting/_apiAdapters.js';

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
      agreements: [agreement], divergences: [disagreement, mixed], singleAttribution: [comparison],
    });
  });

  it('retains incomplete, reported and ambiguous attributions in their original section', () => {
    const rows = [row('empty'), row('single', ['one']), row('missing', ['one'], []),
      row('third party', ['one'], ['受访方（转述）']), row('unresolved', ['匿名'], ['匿名']),
      row('partly known', ['one', '无署名'], ['one']), row('no ref', [''], [''])];
    expect(partitionConsensus(rows, resolve).divergences).toEqual(rows);
  });

  it('requires each side to resolve under the active roster and honours a rejected source label', () => {
    const rows = [row('other meeting', ['three'], ['three']), row('rejected', ['录音甲'], ['one'])];
    const reviewed = makeLaneResolver(roster, {}, { '录音甲': { reviewed: false, canonicalName: null, rejected: true } });
    expect(partitionConsensus(rows, reviewed).singleAttribution).toEqual([]);
  });

  it('keeps an empty position or malformed legacy attribution available for review', () => {
    const valid = { by: ['one'], stance: '甲方案' };
    const rows = [
      { kind: 'divergence', sides: [valid, { by: ['one'], stance: '   ' }] },
      { kind: 'divergence', sides: [valid, { by: 'one', stance: '乙方案' }] },
      { kind: 'divergence', sides: [valid, null] },
    ];
    expect(partitionConsensus(rows, resolve).divergences).toEqual(rows);
  });

  it('renders both historical author fields and preserves incomplete sides with no confirmed authors', () => {
    const sides = [{ stance: '甲方案', by_ids: ['one'] }, { stance: '乙方案', by: ['two'], by_ids: ['one'] },
      { stance: '待查', by: ['two', null] }, null];
    const a = adaptApiAnalysis({ sections: [{ id: 'consensus', body: [{ id: 'd', kind: 'divergence', sides }] }] });
    expect(a.consensus[0].sides.map(s => s.by)).toEqual([['one'], ['two'], [], []]);
    expect(partitionConsensus(a.consensus, resolve).singleAttribution).toEqual([]);
  });
});
