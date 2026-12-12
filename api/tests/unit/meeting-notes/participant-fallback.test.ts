import { describe, it, expect } from 'vitest';
import {
  applyParticipantFallback, loadKnownParticipantLabels, type KnownParticipantLabel,
} from '../../../src/modules/meeting-notes/runs/participantFallback.js';

type Entry = Record<string, unknown>;

const SELF = (label: string, name: string, role: string | null = null, identityStatus = 'context_supported_role'): KnownParticipantLabel =>
  ({ origin: 'self', label, name, role, identityStatus });
const TWIN = (label: string, name: string, role: string | null = null, identityStatus = 'explicit_role'): KnownParticipantLabel =>
  ({ origin: 'twin', label, name, role, identityStatus });

const placeholder = (name: string, role?: string): Entry => ({ id: 'local:1', name, role, confirmedPersonId: null });

describe('participantFallback · 未匹配的占位说话人默认给角色标签', () => {
  it('已确认到人的条目原样不动，即使有同名标签', () => {
    const next: Entry[] = [{ id: 'p-uuid', name: '说话人1', role: '汇报人', confirmedPersonId: 'p-uuid' }];
    const r = applyParticipantFallback(next, [SELF('说话人1', '主持人（待实名）')]);
    expect(r.participants).toEqual(next);
    expect(r.carried).toBe(0);
    expect(r.defaulted).toBe(0);
  });

  it('有名字的条目不处理', () => {
    const next: Entry[] = [{ id: 'local:2', name: '胡胜', confirmedPersonId: null }];
    expect(applyParticipantFallback(next, []).participants).toEqual(next);
  });

  it('本场已有的角色标签优先于同稿会议的标签', () => {
    const r = applyParticipantFallback(
      [placeholder('说话人3')],
      [TWIN('说话人3', '同稿上的标签'), SELF('说话人3', '品牌宣传片旁白（非与会人员）', '非自然人：旁白', 'non_person')],
    );
    expect(r.participants[0]).toMatchObject({
      name: '品牌宣传片旁白（非与会人员）', role: '非自然人：旁白', rawLabel: '说话人3',
      identityStatus: 'non_person', confirmedPersonId: null, participantFallback: 'carried',
    });
    expect(r.carried).toBe(1);
    expect(r.defaulted).toBe(0);
  });

  it('本场优先与传入顺序无关；「说话人 3」与「说话人3」算同一标签', () => {
    const r = applyParticipantFallback(
      [placeholder('说话人 3')],
      [SELF('说话人3', '本场标签'), TWIN('说话人 3', '同稿标签')],
    );
    expect(r.participants[0]).toMatchObject({ name: '本场标签', rawLabel: '说话人 3' });
  });

  it('只有同稿会议的标签时照常复用，并保留模型本轮给出的 role 以外的字段', () => {
    const next: Entry[] = [{ id: 'local:4', name: '说话人4', role: '', speakingPct: 12, confirmedPersonId: null }];
    const r = applyParticipantFallback(next, [TWIN('说话人4', '零售部汇报人（待实名）', '零售部代发汇报人')]);
    expect(r.participants[0]).toMatchObject({
      name: '零售部汇报人（待实名）', role: '零售部代发汇报人', speakingPct: 12, identityStatus: 'explicit_role',
    });
    expect(r.carried).toBe(1);
  });

  it('没有已知标签时，用模型给的 role 生成「角色（待实名）」', () => {
    const r = applyParticipantFallback([placeholder('说话人2', ' 南京业务推进人 ')], []);
    expect(r.participants[0]).toMatchObject({
      name: '南京业务推进人（待实名）', role: ' 南京业务推进人 ', rawLabel: '说话人2',
      identityStatus: 'default_role', participantFallback: 'default',
    });
    expect(r.defaulted).toBe(1);
    expect(r.carried).toBe(0);
  });

  it.each([undefined, null, '', '   ', '—', '-', '/', '说话人3', '主'.repeat(61)])('role 是 %j 时保持「说话人N」', (role) => {
    const next: Entry[] = [placeholder('说话人5', role as string | undefined)];
    const r = applyParticipantFallback(next, []);
    expect(r.participants).toEqual(next);
    expect(r.defaulted).toBe(0);
  });

  it('同一条目不会同时计入复用和默认', () => {
    const r = applyParticipantFallback(
      [placeholder('说话人1', '主持人'), placeholder('说话人2', '记录人'), placeholder('说话人6'), placeholder('说话人7')],
      [SELF('说话人1', '主持人（活动主办方，待实名）', '主持人（活动主办方，待实名）')],
    );
    expect(r.carried).toBe(1);
    expect(r.defaulted).toBe(1);
    expect(r.participants.map((p) => p.name)).toEqual([
      '主持人（活动主办方，待实名）', '记录人（待实名）', '说话人6', '说话人7',
    ]);
  });
});

describe('participantFallback · loadKnownParticipantLabels', () => {
  const db = (rows: unknown[]) => ({ query: async (sql: string, params: unknown[]) => {
    expect(sql).toContain('mp.metadata->\'evidence\'->>\'sourceHash\'');
    expect(sql).toContain("a.content = s.content AND a.workspace_id <> s.workspace_id");
    expect(params).toEqual(['m-1']);
    return { rows };
  } });

  it('只收「有称呼、有显示名、显示名不是占位」的行', async () => {
    const rows = [
      { origin: 'self', label: '说话人1', name: '主持人（待实名）', role: '主持人', identity_status: 'context_supported_role' },
      { origin: 'twin', label: '说话人2', name: '说话人2', role: null, identity_status: 'explicit_role' },
      { origin: 'twin', label: null, name: '旁白', role: null, identity_status: 'non_person' },
      { origin: 'self', label: '说话人4', name: '  ', role: 'x', identity_status: 'non_person' },
    ];
    expect(await loadKnownParticipantLabels(db(rows), 'm-1')).toEqual([
      { origin: 'self', label: '说话人1', name: '主持人（待实名）', role: '主持人', identityStatus: 'context_supported_role' },
    ]);
  });

  it('查询没有返回行时得到空列表', async () => {
    expect(await loadKnownParticipantLabels({ query: async () => ({}) }, 'm-1')).toEqual([]);
  });
});
