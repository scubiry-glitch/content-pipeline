import { describe, expect, it } from 'vitest';
import { makeLaneResolver, makeMeetingParticipantLookup, sourceParticipant } from '../../../../webapp/src/prototype/meeting/_participantRefs.js';
import { pickPerson } from '../../../../webapp/src/prototype/meeting/_fixtures.js';
import { momentBody, momentSpeaker } from '../../../../webapp/src/prototype/meeting/_atoms.js';
import { tensionPositions } from '../../../../webapp/src/prototype/meeting/_tensionPositions.js';

describe('meeting workbench speaker attribution', () => {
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

  it('uses the same source identity for belief lanes and cross-meeting labels', () => {
    const resolve = makeLaneResolver([{ id: 'local:2', name: '乙方' }, { id: 'local:1', name: '甲方' }], {}, {});
    expect(resolve('p1')).toBe('local:1');
    expect(resolve('p3')).toBeUndefined();
    expect(sourceParticipant(pickPerson('p1', '经办代表')).name).toBe('经办代表');
    expect(sourceParticipant(pickPerson('p1', null)).name).toBe('参会人（待确认）');
  });
});
