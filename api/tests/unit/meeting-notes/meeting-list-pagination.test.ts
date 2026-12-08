import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { createRouter } from '../../../src/modules/meeting-notes/router.js';

describe('meeting library pagination', () => {
  it('continues past 100, including meetings with the same creation time', async () => {
    const timestamp = '2026-12-07 15:30:00.123456+00';
    const rows = Array.from({ length: 101 }, (_, i) => ({
      id: String(101 - i).padStart(3, '0'),
      cursor_created_at: timestamp,
    }));
    const query = vi.fn(async (sql: string, params: unknown[]) => {
      if (!sql.includes('FROM assets a')) return { rows: [] };
      const [limit, status, , date, afterId] = params;
      expect(limit).toBe(101);
      expect(status).toBe('archived');
      if (afterId !== null) expect(date).toBe(timestamp);
      return { rows: rows.filter((row) => afterId === null || row.id < String(afterId)).slice(0, Number(limit)) };
    });
    const app = Fastify();
    try {
      await app.register(createRouter({ deps: { db: { query } } } as unknown as MeetingNotesEngine));
      const headers = { 'x-api-key': process.env.ADMIN_API_KEY || 'dev-api-key-change-in-production' };
      const url = '/meetings?status=archived&limit=100';
      const first = (await app.inject({ url, headers })).json();
      expect(first.items).toHaveLength(100);
      expect(first.items[99].id).toBe('002');
      expect(first.items[99]).not.toHaveProperty('cursor_created_at');
      expect(first.nextCursor).toBeTruthy();
      const second = (await app.inject({ url: url + '&cursor=' + first.nextCursor, headers })).json();
      expect(second.items.map((row: { id: string }) => row.id)).toEqual(['001']);
      expect(second.nextCursor).toBeNull();
    } finally {
      await app.close();
    }
  });
});
