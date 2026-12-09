import { describe, expect, it } from 'vitest';
import { makeLaneResolver, makeMeetingParticipantLookup, sourceParticipant, tensionSpeakerRefs } from '../../../../webapp/src/prototype/meeting/_participantRefs.js';
import { pickPerson } from '../../../../webapp/src/prototype/meeting/_fixtures.js';
import { momentBody, momentSpeaker } from '../../../../webapp/src/prototype/meeting/_atoms.js';
import { tensionPositions } from '../../../../webapp/src/prototype/meeting/_tensionPositions.js';

describe('meeting workbench speaker attribution', () => {
  it('places documented positions on a personal lane only when the minutes identify the speaker', () => {
    const resolve = makeLaneResolver([{ id: 'wang', name: '王总' }, { id: 'gong', name: '龚总' }], {}, {});
    const between = ['汽车公司', '合作银行'];
    const evidence = [{ party: '汽车公司' }, { party: '合作银行' }];
    expect(tensionSpeakerRefs({ between, sourceReview: { kind: 'documented', evidence } }, resolve)).toEqual([]);
    const named = [...evidence, { party: '汽车公司', speaker: '王总' }, { party: '王总' }, { party: '龚总', reported: true }];
    expect(tensionSpeakerRefs({ between, sourceReview: { kind: 'documented', evidence: named } }, resolve)).toEqual(['wang']);
  });
  it('keeps a reported position on the recorded speaker even when the other party also has a lane', () => {
    const resolve = makeLaneResolver([{ id: 'a', name: '甲方', rawLabel: '录音一' }, { id: 'b', name: '乙方' }], {}, {});
    expect(tensionSpeakerRefs({ between: ['a', 'b'], sourceReview: { kind: 'reported', evidence: [
      { speaker: '录音一', party: '甲方' }, { speaker: '甲方', party: '乙方', reported: true },
    ] } }, resolve)).toEqual(['a']);
    expect(tensionSpeakerRefs({ between: ['a', 'b'] }, resolve)).toEqual(['a', 'b']);
  });
  it('uses the identified speaker for a reported one-sided position', () => {
    const resolve = makeLaneResolver([{ id: 'a', name: '甲方代表' }, { id: 'b', name: '乙方代表' }], {}, {});
    const card = (speaker: string) => ({
      between: ['甲方代表'],
      sourceReview: { kind: 'single', evidence: [{ party: '甲方代表', speaker, reported: true }] },
    });
    expect(tensionSpeakerRefs(card('会议纪要'), resolve)).toEqual([]);
    expect(tensionSpeakerRefs(card('乙方代表'), resolve)).toEqual(['b']);
    expect(tensionSpeakerRefs({ between: ['a'], sourceReview: { kind: 'single' } }, resolve)).toEqual(['a']);
  });
  it('puts only directly attributed statements on personal timelines when the opposing voice is unclear', () => {
    const resolve = makeLaneResolver([{ id: 'a', name: '采购代表', rawLabel: '录音一' }, { id: 'b', name: '供应代表' }], {}, {});
    const sharedChannel = { speaker: '录音一', party: '混合声道' };
    expect(tensionSpeakerRefs({ between: ['a', 'b'], sourceReview: { kind: 'unclear', evidence: [
      { speaker: '录音一', party: '供应代表', reported: true }, sharedChannel,
      { speaker: '录音一', party: '采购代表' }, { speaker: '录音一', party: '采购代表' },
    ] } }, resolve)).toEqual(['a']);
    expect(tensionSpeakerRefs({ between: ['a', 'b'], sourceReview: { kind: 'unclear', evidence: [
      sharedChannel, { speaker: '录音一', party: '供应代表' },
    ] } }, resolve)).toEqual([]);
  });
  it('maps a reviewed channel with a role on B back to its speaker on C', () => {
    const roster = [{ id: 'local:2', name: '说话人1' }, { id: 'local:4', name: '说话人3' }];
    const resolve = makeLaneResolver(roster, {}, {});
    const party = '说话人1（课程介绍）';
    const quote = { party, speaker: '说话人1' };
    const other = '说话人3（提出试点）';
    const card = { between: [party, other], sourceReview: { kind: 'channels', evidence: [quote, { party: other, speaker: '说话人3' }] } };
    expect(tensionSpeakerRefs(card, resolve)).toEqual(['local:2', 'local:4']);
    for (const conflicting of [{ ...quote, reported: true }, { ...quote, speaker: '说话人3' }]) {
      const refs = tensionSpeakerRefs({ ...card, sourceReview: { kind: 'options', evidence: [quote, conflicting] } }, resolve);
      expect(refs.map(resolve)).toEqual([undefined, undefined]);
    }
    const rejected = makeLaneResolver(roster, {}, { '说话人1': { reviewed: false, rejected: true, canonicalName: null } });
    expect(tensionSpeakerRefs(card, rejected).map(rejected)).toEqual([undefined, 'local:4']);
  });
  it('maps numbered references to this meeting even when its local rows are reordered', () => {
    const lookup = makeMeetingParticipantLookup([
      { id: 'local:2', name: '财务负责人' }, { id: 'local:1', name: '主持人' },
    ], {}, {});
    expect(lookup('p1').name).toBe('主持人');
    expect(lookup('p2 （#t8）').name).toBe('财务负责人');
    expect(lookup('local:2').name).toBe('财务负责人');
    expect(lookup('p3').name).toBe('参会人（待确认）');
    expect(makeMeetingParticipantLookup([], {}, {})('p1').name).toBe('参会人（待确认）');
  });

  it('uses confirmed names and preserves a role explicitly attributed in the source', () => {
    const uuid = '00000000-0000-4000-a000-000000000001';
    const lookup = makeMeetingParticipantLookup([{ id: uuid, name: '现场主持' }], {}, {
      现场主持: { reviewed: true, canonicalName: '林老师', confirmedId: uuid },
    });
    expect([lookup('p1').name, lookup(uuid).name, lookup('现场主持').name]).toEqual(['林老师', '林老师', '林老师']);
    expect(lookup('外部评审代表').name).toBe('外部评审代表');
    expect(lookup('00000000-0000-4000-a000-000000000002').name).toBe('参会人（待确认）');
  });

  it('retains the speaker ID and both distinct statements in anchored quotes', () => {
    const first = 'p1 （#t3）：要求先审议。';
    const second = 'local:2 （#t4）：建议先试点。';
    expect(momentSpeaker(second)).toBe('local:2 （#t4）');
    expect(momentBody(second)).toBe('建议先试点。');
    expect(tensionPositions('', [first, second], [
      { id: 'local:1', name: '主持人', ref: 'p1' },
      { id: 'local:2', name: '项目代表', ref: 'p2' },
    ])).toEqual(['要求先审议。', '建议先试点。']);
  });

  it('未确认的显示名不能作为第二个可辨认的立场', () => {
    expect(tensionPositions('', ['小林：先做试点。','p2：明年再启动。'], [
      { id:'p1', name:'小林' }, { id:'p2', name:'参会人（待确认）' },
    ])).toEqual(['先做试点。','']);
  });

  it('uses the same source identity for belief lanes and cross-meeting labels', () => {
    const resolve = makeLaneResolver([{ id: 'local:2', name: '乙方' }, { id: 'local:1', name: '甲方' }], {}, {});
    expect(resolve('p1')).toBe('local:1');
    expect(resolve('p3')).toBeUndefined();
    expect(sourceParticipant(pickPerson('p1', '经办代表')).name).toBe('经办代表');
    expect(sourceParticipant(pickPerson('p1', null)).name).toBe('参会人（待确认）');
  });

  it('resolves a unique transcript channel and explicit source label within this roster', () => {
    const names = { eventId: '说话人A' };
    const roster = [{ id: 'local:1', name: '说话人A' }, { id: 'local:2', name: '采购方', rawLabel: '073' }];
    const resolve = makeLaneResolver(roster, names, {});
    expect(resolve('eventId')).toBe('local:1');
    expect(resolve('073')).toBe('local:2');
    expect(makeLaneResolver([], names, {})('eventId')).toBeUndefined();
    expect(makeLaneResolver([...roster, {id: 'other', name: '说话人A'}], names, {})('eventId')).toBeUndefined();
    expect(makeLaneResolver(roster, names, { '说话人A': {reviewed:false, rejected:true, canonicalName:null} })('eventId')).toBeUndefined();
    expect(makeLaneResolver(roster, names, { '073': {reviewed:true, canonicalName:'另一个人'} })('073')).toBeUndefined();
  });
});
