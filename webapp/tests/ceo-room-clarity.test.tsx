import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { MeetingEvidence, RoomAgendaAction } from '../src/apps/ceo/rooms/_shared/RoomHeroShared';
import { formatMeetingChip } from '../src/apps/ceo/rooms/_shared/meetingTitle';
import { CommitmentTriagePanel } from '../src/apps/ceo/planning/CommitmentTriagePanel';
import { ceoPlanningApi } from '../src/apps/ceo/planning/planningApi';
import { priorityRoom, prismPoints, roomStatus } from '../src/apps/ceo/shared/roomPulse';
import { getRoomsPulse } from '../../api/src/modules/ceo/rooms/pulse';

// 用真实 pulse 生成推荐结果和稳定议程键，只模拟底层查询，不在前端测试里重写排序。
function pulseFixture(doneKeys: string[] = [], towerId = 'audit1') {
  const now = new Date('2026-12-08T08:00:00Z');
  const report = (id: string) => ({
    id, generated_at: now,
    payload: {
      headline: '截止日需要确认', questions: [{ q: '谁来确认？' }],
      findings: [
        { kind: 'overdue', severity: 'high', evidence: [{ meetingId: 'meeting1' }] },
        { kind: 'delayed', severity: 'medium' },
        { kind: 'stalled', severity: 'medium' },
      ],
    },
  });
  return getRoomsPulse({
    async query(sql) {
      if (sql.includes('FROM ceo_prisms')) return { rows: [{ coord: 0, board_score: 0.13, alignment: null }] };
      if (sql.includes('FROM ceo_tower_delay_shapes')) return { rows: [report(towerId)] };
      if (sql.includes('FROM ceo_boardroom_consistency')) return { rows: [report('previous')] };
      if (sql.includes('FROM ceo_say_do_audits')) return { rows: [report('compass1')] };
      if (sql.includes('FROM ceo_planning_items')) {
        return { rows: doneKeys.map(source_key => ({ source_key, state: 'done', wk: '2026-12-07' })) };
      }
      return { rows: [] };
    },
  }, 'workspace1', { now });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('首页保留零分，无分排后，已收口的诊断不再推荐', async () => {
  const pulse = await pulseFixture();
  const { tower, compass } = pulse.rooms;
  expect(prismPoints(tower.prismScore)).toBe(0);
  expect(prismPoints(compass.prismScore)).toBeNull();
  expect(prismPoints(0.279)).toBe(28);
  expect(priorityRoom(pulse)).toBe(tower);
  expect(priorityRoom({ ...pulse, priorityRoom: null })).toBeUndefined();

  const legacy = await pulseFixture(['manual:audit1']);
  expect(roomStatus(legacy.rooms.tower, legacy).label).toBe('已办结');
  expect(priorityRoom(legacy)).toBe(legacy.rooms.boardroom);

  // 同一批发现重算后结果行会变，规划台稳定键仍能识别之前的办结记录。
  const closed = await pulseFixture([tower.agendaKey!], 'audit2');
  expect(closed.rooms.tower.agendaKey).toBe(tower.agendaKey);
  expect(roomStatus(closed.rooms.tower, closed).label).toBe('已办结');
  expect(priorityRoom(closed)).toBe(closed.rooms.boardroom);
  const allDone = await pulseFixture([tower.agendaKey!, pulse.rooms.boardroom.agendaKey!, compass.agendaKey!]);
  expect(priorityRoom(allDone)).toBeUndefined();
  expect(priorityRoom({ ...pulse, rooms: {}, priorityRoom: null })).toBeUndefined();
});

it('房间内按当前报告入议程，失败可重试，保存后禁止重复提交', async () => {
  const pulse = await pulseFixture();
  const { tower } = pulse.rooms;
  expect(tower.agendaKey).toMatch(/^manual:fk\.tower\.[0-9a-f]{16}$/);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(pulse))));
  const save = vi.spyOn(ceoPlanningApi, 'saveItem').mockRejectedValueOnce(new Error()).mockResolvedValue(undefined);
  let root!: ReturnType<typeof create>;
  const render = (generatedAt: string) => <RoomAgendaAction slug="tower" generatedAt={generatedAt} />;
  await act(async () => { root = create(render('older')); });
  expect(root.root.findAllByType('button')).toHaveLength(0);
  await act(async () => { root.update(render(tower.generatedAt!)); });
  await act(async () => { await root.root.findByType('button').props.onClick(); });
  expect(save).toHaveBeenCalledTimes(1);
  expect(root.root.findByProps({ role: 'alert' }).children.join('')).toContain('重试');
  expect(root.root.findByType('button').props.disabled).toBe(false);
  await act(async () => { await root.root.findByType('button').props.onClick(); });
  expect(save).toHaveBeenCalledTimes(2);
  const planned = { state: 'planned', title: '【协调·拖延的形状】截止日需要确认', nextStep: '谁来确认？' };
  expect(save).toHaveBeenNthCalledWith(1, tower.agendaKey, planned);
  expect(save).toHaveBeenNthCalledWith(2, tower.agendaKey, planned);
  expect(root.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  expect(root.root.findByType('button').props.disabled).toBe(true);
  act(() => root.unmount());
});

it('会议依据默认展开、去重，并保留原会议链接与文件名中的本地日期', () => {
  const entry = { meetingId: 'm', title: '20261026_项目复盘_得到大脑会议纪要', date: '2026-10-25' };
  expect(formatMeetingChip(entry.title, entry.date)).toBe('10-26 项目复盘');
  const root = create(<MemoryRouter><MeetingEvidence evidence={[entry, entry, { ...entry, title: 'test-meeting', meetingId: 't' }]} /></MemoryRouter>);
  expect(root.root.findByType('details').props.open).toBe(true);
  expect(root.root.findByType('summary').children.join('')).toContain('1 场会');
  expect(root.root.findByType('a').props.href).toBe('/meeting/m/a');
  root.unmount();
});

it('历史清账先预览，确认后只发送预览中的候选 ID', async () => {
  vi.spyOn(ceoPlanningApi, 'getCommitmentTriage').mockResolvedValue({
    counts:{openTotal:3, overdue:0, noDue:3, unowned:3, closed7d:0}, overdue:[], noDue:[],
  });
  const result = {mode:'archive_placeholder_owners',olderThanDays:90,dryRun:true,matched:2,updated:0,updatedIds:[]};
  const batches = vi.spyOn(ceoPlanningApi, 'batchTriageCommitments')
    .mockResolvedValueOnce({...result,candidateIds:['a','b']})
    .mockResolvedValueOnce({...result,dryRun:false,updated:1,updatedIds:['b']});
  let root!: ReturnType<typeof create>;
  await act(async () => { root = create(<CommitmentTriagePanel scopeId="scope" today="2026-12-08" />); });
  const button = (name: string) => root.root.findAllByType('button').find(b => b.children.join('').includes(name))!;
  await act(async () => { button('预览历史清账').props.onClick(); });
  expect(batches).toHaveBeenCalledTimes(1);
  expect(batches.mock.calls[0][0]).toMatchObject({dryRun:true,olderThanDays:90,scopeId:'scope'});
  await act(async () => { button('确认归档').props.onClick(); });
  expect(batches.mock.calls[1][0]).toMatchObject({dryRun:false,candidateIds:['a','b']});
  expect(root.root.findByProps({role:'status'}).children.join('')).toContain('已归档 1 条');
  root.unmount();
});
