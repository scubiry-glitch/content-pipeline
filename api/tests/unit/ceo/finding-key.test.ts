// CEO finding 稳定身份（G-F1）
// Relates: 03-architecture/ADR/006-ceo-snr-audit-2026-12-10.md §12 G-F1 / D-F1（§10 finding 身份）
//
// 问题：办结状态挂在结果行 id 上（manual:<rowId>），房间每次重算 rowId 都换新，
// 处理过的同一件事又以"新"出现在"今日先看"（审计 §12 H-3）。

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findingKey, findingSubjectIds, roomFindingsKey } from '../../../src/modules/ceo/shared/findingKey.js';
import { FLAGSHIP_ROOM_SPECS, extractRoomPulse, getRoomsPulse, pickPriorityRoom, roomAgendaKeys } from '../../../src/modules/ceo/rooms/pulse.js';

const spec = (room: string) => FLAGSHIP_ROOM_SPECS.find((s) => s.room === room)!;

describe('findingKey · 主体 id 决定身份，文本不进 key', () => {
  const f = { kind: 'overdue', severity: 'high', text: '7 条逾期', evidence: [{ meetingId: 'm2' }, { meetingId: 'm1', commitmentId: 'c9' }] };

  it('换措辞、换证据顺序：key 不变', () => {
    const again = { ...f, text: '七条承诺逾期了', evidence: [{ meetingId: 'm1', commitmentId: 'c9' }, { meetingId: 'm2' }] };
    expect(findingKey('tower', again)).toBe(findingKey('tower', f));
  });

  it('主体集合变化、房间或 kind 不同：key 不同', () => {
    expect(findingKey('tower', { ...f, evidence: [{ meetingId: 'm1' }] })).not.toBe(findingKey('tower', f));
    expect(findingKey('boardroom', f)).not.toBe(findingKey('tower', f));
    expect(findingKey('tower', { ...f, kind: 'stalled' })).not.toBe(findingKey('tower', f));
  });

  it('主体 id 取自 evidence 的会议 / 资料 / 承诺 / 人员 id 与 lineIds', () => {
    expect(findingSubjectIds({
      evidence: [{ meetingId: 'm1' }, { assetId: 'a1' }, { commitmentId: 'c1' }, { personId: 'p1' }],
      lineIds: ['L1'],
    })).toEqual(['asset:a1', 'commitment:c1', 'line:L1', 'meeting:m1', 'person:p1']);
  });

  it('房间级 key：finding 集合不变则不变，新增 finding 则变', () => {
    const k1 = roomFindingsKey('tower', [f, { kind: 'x', evidence: [] }]);
    const k2 = roomFindingsKey('tower', [{ kind: 'x', evidence: [], text: '换了' }, { ...f, text: '换了' }]);
    expect(k1).toBe(k2);
    expect(roomFindingsKey('tower', [f])).not.toBe(k1);
    expect(roomFindingsKey('tower', [])).toBeNull();
  });
});

describe('pulse · 办结挂在 finding 集合上，重算不丢', () => {
  const payload = (headline: string) => ({
    headline,
    generatedAt: new Date().toISOString(),
    findings: [{ kind: 'overdue', severity: 'high', text: headline, evidence: [{ meetingId: 'm1' }] }],
  });

  it('两次重算（rowId 不同、措辞不同）得到同一个 agendaKey', () => {
    const a = extractRoomPulse(spec('tower'), { id: 'row-1', payload: payload('7 条逾期') }, null);
    const b = extractRoomPulse(spec('tower'), { id: 'row-2', payload: payload('七条逾期') }, null);
    expect(a.agendaKey).toMatch(/^manual:fk\.tower\./);
    expect(b.agendaKey).toBe(a.agendaKey);
  });

  it('已办结（新键）的房间重算后仍不进"今日先看"', () => {
    const a = extractRoomPulse(spec('tower'), { id: 'row-1', payload: payload('7 条逾期') }, null);
    const b = extractRoomPulse(spec('tower'), { id: 'row-2', payload: payload('七条逾期') }, null);
    expect(pickPriorityRoom({ rooms: { tower: b } as any, doneSourceKeys: [a.agendaKey!] })).toBeNull();
  });

  it('兼容旧键：此前按 manual:<rowId> 办结的仍算办结', () => {
    const a = extractRoomPulse(spec('tower'), { id: 'row-1', payload: payload('7 条逾期') }, null);
    expect(roomAgendaKeys(a)).toEqual([a.agendaKey, 'manual:row-1']);
    expect(pickPriorityRoom({ rooms: { tower: a } as any, doneSourceKeys: ['manual:row-1'] })).toBeNull();
  });

  it('getRoomsPulse：重算换了 rowId，已办结的房间不再被推荐', async () => {
    const first = extractRoomPulse(spec('tower'), { id: 'row-old', payload: payload('旧措辞') }, null);
    const db: any = {
      query: async (sql: string) => {
        if (sql.includes('FROM ceo_tower_delay_shapes')) return { rows: [{ id: 'row-new', generated_at: new Date(), payload: payload('新措辞') }] };
        if (sql.includes('FROM ceo_planning_items')) return { rows: [{ source_key: first.agendaKey, state: 'done', wk: null }] };
        return { rows: [] };
      },
    };
    const res = await getRoomsPulse(db, 'ws-1');
    expect(res.rooms.tower.rowId).toBe('row-new');
    expect(res.priorityRoom).toBeNull();
  });
});

describe('前端写入方使用 agendaKey（G-F1）', () => {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const CEO = resolve(HERE, '../../../../webapp/src/apps/ceo');
  it.each([
    'rooms/_shared/RoomHeroShared.tsx',
    'planning/RoomsChallengesStrip.tsx',
    'shared/roomPulse.ts',
  ])('%s 不再拼 manual:<rowId>', (rel) => {
    const src = readFileSync(join(CEO, rel), 'utf8');
    expect(src).not.toMatch(/manual:\$\{(\w+\.)?rowId\}/);
    expect(src).toMatch(/agendaKey/);
  });
});
