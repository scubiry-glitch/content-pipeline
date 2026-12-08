/**
 * 六个房间「读最新诊断」接口附带 ViewMeta（ADR-006 P1.4）：有诊断 → ok；无诊断 → empty
 */
import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import { createCompassRouter } from '../../../src/modules/ceo/rooms/compass/router.js';
import { createSituationRouter } from '../../../src/modules/ceo/rooms/situation/router.js';
import { createTowerRouter } from '../../../src/modules/ceo/rooms/tower/router.js';
import { createWarRoomRouter } from '../../../src/modules/ceo/rooms/war-room/router.js';
import { createBoardroomRouter } from '../../../src/modules/ceo/rooms/boardroom/router.js';
import { createBalconyRouter } from '../../../src/modules/ceo/rooms/balcony/router.js';

const ROUTES = [
  { name: 'compass', factory: createCompassRouter, path: '/say-do', key: 'audit' },
  { name: 'situation', factory: createSituationRouter, path: '/blindspot-radar', key: 'radar' },
  { name: 'tower', factory: createTowerRouter, path: '/delay-shape', key: 'audit' },
  { name: 'war-room', factory: createWarRoomRouter, path: '/premortem', key: 'audit' },
  { name: 'boardroom', factory: createBoardroomRouter, path: '/consistency', key: 'audit' },
  { name: 'balcony', factory: createBalconyRouter, path: '/three-questions', key: 'audit' },
] as const;

function engineWith(payload: Record<string, unknown> | null) {
  const db = { query: async () => ({ rows: payload ? [{ payload }] : [] }) };
  return { deps: { db } } as any;
}

async function get(factory: (engine: any) => any, path: string, payload: Record<string, unknown> | null) {
  const app = Fastify();
  await app.register(factory(engineWith(payload)));
  const res = await app.inject({ method: 'GET', url: path });
  await app.close();
  return res;
}

describe('房间标志 AI 功能接口 · ViewMeta', () => {
  for (const r of ROUTES) {
    it(`${r.name} ${r.path}：有诊断 → meta.display_state=ok，诊断原样返回`, async () => {
      const generatedAt = new Date(Date.now() - 3_600_000).toISOString();
      const res = await get(r.factory, r.path, { generatedAt, degraded: false, headline: 'x' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body[r.key]).toMatchObject({ headline: 'x' });
      expect(body.meta).toEqual({ source: 'unknown', freshness: generatedAt, display_state: 'ok' });
    });

    it(`${r.name} ${r.path}：从未生成 → meta.display_state=empty`, async () => {
      const res = await get(r.factory, r.path, null);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body[r.key]).toBeNull();
      expect(body.meta.display_state).toBe('empty');
    });
  }
});
