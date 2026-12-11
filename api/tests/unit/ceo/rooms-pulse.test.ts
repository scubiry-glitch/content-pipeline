/**
 * CEO 六房间实时脉冲总览（/api/v1/ceo/rooms/pulse）
 */
import { describe, it, expect } from 'vitest';
import { FLAGSHIP_ROOM_SPECS, extractRoomPulse, getRoomsPulse, pickPriorityRoom, roomAgendaKey } from '../../../src/modules/ceo/rooms/pulse.js';
import { pickHardestRoomChallenge, roomPulseGridElements } from '../../../src/modules/ceo/planning/feishuPush.js';

describe('rooms/pulse', () => {
  it('覆盖全部 6 个房间标志 AI 规格', () => {
    expect(FLAGSHIP_ROOM_SPECS.map((s) => s.room).sort()).toEqual(
      ['balcony', 'boardroom', 'compass', 'situation', 'tower', 'war-room'],
    );
  });

  it('extractRoomPulse 统一抽取不同结构的 headline / topQuestion / findings（含 Balcony observations）', () => {
    const balconySpec = FLAGSHIP_ROOM_SPECS.find((s) => s.room === 'balcony')!;
    const b = extractRoomPulse(balconySpec, {
      id: 'row-1',
      generated_at: '2026-12-08T02:00:00Z',
      payload: {
        headline: '511 项承诺无死线',
        questions: [{ label: '承诺', question: '为什么一直不关掉？', anchor: '342 天' }],
        observations: [{ kind: 'a', text: 'x' }, { kind: 'b', text: 'y' }],
        degraded: false,
      },
    }, 0.68);
    expect(b).toMatchObject({
      room: 'balcony', rowId: 'row-1', headline: '511 项承诺无死线',
      topQuestion: '为什么一直不关掉？', findingCount: 2, prismScore: 0.68,
    });

    const towerSpec = FLAGSHIP_ROOM_SPECS.find((s) => s.room === 'tower')!;
    const t = extractRoomPulse(towerSpec, {
      id: 'row-2',
      payload: {
        headline: '91% 病根在会上',
        questions: [{ q: '为何不定死线？', finding: 'no_due' }],
        findings: [{ severity: 'high' }, { severity: 'medium' }],
      },
    }, 0.45);
    expect(t).toMatchObject({ topQuestion: '为何不定死线？', findingCount: 2, highSeverityCount: 1 });
  });

  it('getRoomsPulse 单表报错不影响其他房间与六棱镜读取', async () => {
    const db: any = {
      query: async (sql: string) => {
        if (sql.includes('FROM ceo_prisms')) {
          return { rows: [{ alignment: 0.27, board_score: 0.6, coord: 0.4, team: 0.75, ext: 0.6, self: 0.5, computed_at: '2026-12-08T00:00:00Z' }] };
        }
        if (sql.includes('FROM ceo_say_do_audits')) {
          return { rows: [{ id: 'a1', generated_at: '2026-12-08T01:00:00Z', payload: { headline: '主线零会议', questions: [{ q: '还是主线吗？' }], findings: [{ severity: 'high' }] } }] };
        }
        if (sql.includes('FROM ceo_planning_items')) {
          return { rows: [{ source_key: 'manual:a1' }] };
        }
        if (sql.includes('ceo_blindspot_radars')) throw new Error('missing table');
        return { rows: [] };
      },
    };
    const res = await getRoomsPulse(db, 'ws-1', { now: new Date('2026-12-08T02:00:00Z') });
    expect(res.rooms.compass.headline).toBe('主线零会议');
    expect(res.rooms.compass.prismScore).toBe(0.27);
    expect(res.rooms.situation.headline).toBeNull();
    expect(res.plannedCount).toBe(1);
    expect(res.savedSourceKeys).toEqual(['manual:a1']);
    // G-H1：读取失败要标出来，不能和"尚未生成"混在一起
    expect(res.rooms.situation.loadFailed).toBe(true);
    expect(res.rooms.compass.loadFailed).toBe(false);
    expect(res.rooms.tower.loadFailed).toBe(false);
    expect(res.failedSources).toEqual([]);
  });

  describe('G-H1 · 读取失败可见', () => {
    const failing = (pred: (sql: string) => boolean) => ({
      query: async (sql: string) => {
        if (pred(sql)) throw new Error('boom');
        return { rows: [] };
      },
    });

    it('六张结果表全部失败：每个房间都标 loadFailed，而不是全空', async () => {
      const res = await getRoomsPulse(failing((sql) => FLAGSHIP_ROOM_SPECS.some((s) => sql.includes(s.table))) as any, 'ws-1');
      for (const spec of FLAGSHIP_ROOM_SPECS) {
        expect(res.rooms[spec.room].loadFailed).toBe(true);
        expect(res.rooms[spec.room].rowId).toBeNull();
      }
    });

    it('真实为空时 loadFailed 为 false', async () => {
      const res = await getRoomsPulse(failing(() => false) as any, 'ws-1');
      for (const spec of FLAGSHIP_ROOM_SPECS) expect(res.rooms[spec.room].loadFailed).toBe(false);
      expect(res.failedSources).toEqual([]);
    });

    it('六棱镜、规划台、运行记录失败分别记入 failedSources', async () => {
      const res = await getRoomsPulse(failing((sql) =>
        sql.includes('FROM ceo_prisms') || sql.includes('FROM ceo_planning_items') || sql.includes('FROM mn_runs')) as any, 'ws-1');
      expect(res.failedSources.sort()).toEqual(['planning', 'prisms', 'runs']);
      expect(res.prismComputedAt).toBeNull();
    });

    it('飞书六格：读取失败显示"结论读取失败"，不显示"暂无 AI 结论"', async () => {
      const res = await getRoomsPulse(failing((sql) => sql.includes('ceo_tower_delay_shapes')) as any, 'ws-1');
      const text = JSON.stringify(roomPulseGridElements(res.rooms, new Date('2026-12-11T00:00:00Z')));
      expect(text).toContain('结论读取失败');
      expect(text.match(/结论读取失败/g)).toHaveLength(1);
    });
  });

  describe('G-H2 · 首页与飞书共用一个"今日先看"', () => {
    const item = (room: string, o: Record<string, unknown>) => ({
      room, axis: room, featureName: room, rowId: `row-${room}`, headline: `${room} 结论`, topQuestion: null,
      findingCount: 1, highSeverityCount: 0, generatedAt: '2026-12-10T00:00:00Z', degraded: false,
      prismScore: 0.5, loadFailed: false, ...o,
    });
    const pulseOf = (items: any[], done: string[] = []) => ({
      rooms: Object.fromEntries(items.map((i) => [i.room, i])) as any,
      doneSourceKeys: done,
    });

    it('high 数优先，其次棱镜分低者，再次发现数多者', () => {
      expect(pickPriorityRoom(pulseOf([
        item('compass', { highSeverityCount: 1, prismScore: 0.2 }),
        item('tower', { highSeverityCount: 2, prismScore: 0.9 }),
      ]))?.room).toBe('tower');
      expect(pickPriorityRoom(pulseOf([
        item('compass', { highSeverityCount: 1, prismScore: 0.6 }),
        item('tower', { highSeverityCount: 1, prismScore: 0.3 }),
      ]))?.room).toBe('tower');
      expect(pickPriorityRoom(pulseOf([
        item('compass', { prismScore: null, findingCount: 5 }),
        item('tower', { prismScore: 0.9, findingCount: 1 }),
      ]))?.room).toBe('tower');
    });

    it('按规划台实际写入的 manual:<rowId> 识别已办结', () => {
      expect(roomAgendaKey('row-tower')).toBe('manual:row-tower');
      const p = pulseOf([
        item('tower', { highSeverityCount: 3 }),
        item('compass', { highSeverityCount: 1 }),
      ], ['manual:row-tower']);
      expect(pickPriorityRoom(p)?.room).toBe('compass');
      expect(pickHardestRoomChallenge(p as any)?.room).toBe('compass');
    });

    it('没有结论、读取失败的房间不入选', () => {
      expect(pickPriorityRoom(pulseOf([
        item('tower', { headline: null, highSeverityCount: 5 }),
        item('balcony', { loadFailed: true, highSeverityCount: 4 }),
        item('compass', {}),
      ]))?.room).toBe('compass');
    });

    it('getRoomsPulse 给出 priorityRoom，且与飞书晨间卡选中的房间一致', async () => {
      const db: any = {
        query: async (sql: string) => {
          if (sql.includes('FROM ceo_prisms')) return { rows: [{ alignment: 0.2, board_score: 0.9, coord: 0.9, team: 0.9, ext: 0.9, self: 0.9 }] };
          if (sql.includes('FROM ceo_say_do_audits')) return { rows: [{ id: 'c1', payload: { headline: '罗盘', findings: [{ severity: 'medium' }] } }] };
          if (sql.includes('FROM ceo_tower_delay_shapes')) return { rows: [{ id: 't1', payload: { headline: '塔台', findings: [{ severity: 'high' }] } }] };
          return { rows: [] };
        },
      };
      const res = await getRoomsPulse(db, 'ws-1');
      // 旧首页按棱镜分最低会选罗盘（0.2），旧飞书按 high 数会选塔台：现在两边一致
      expect(res.priorityRoom).toBe('tower');
      expect(pickHardestRoomChallenge(res)?.room).toBe(res.priorityRoom);
    });
  });
});
