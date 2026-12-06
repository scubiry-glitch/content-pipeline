// Public API 测试 - v3.0 内容质量输入体系开放接口测试

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { query } from '../db/connection.js';
import { getRSSStats } from '../services/rssCollector.js';
import { publicAPIRoutes } from './public-api.js';

vi.mock('../db/connection.js', () => ({ query: vi.fn() }));
vi.mock('../services/rssCollector.js', () => ({
  loadRSSConfig: vi.fn().mockResolvedValue({
    categories: {
      technology: {
        name: '科技',
        sources: [{ id: 'tech', name: 'Tech News', priority: 'P1', fetchInterval: 60 }],
      },
    },
  }),
  getRSSStats: vi.fn(),
}));

const mockQuery = vi.mocked(query);

function mockRows(...rows: Record<string, unknown>[]) {
  mockQuery.mockResolvedValueOnce({ rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] });
}

describe('Public API v3.0', () => {
  let fastify: ReturnType<typeof Fastify>;

  beforeAll(async () => {
    fastify = Fastify();
    await fastify.register(cors, {
      origin: true,
      credentials: true,
      allowedHeaders: ['Content-Type', 'X-API-Key', 'Authorization'],
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    });
    await fastify.register(publicAPIRoutes, { prefix: '/api/v3' });
  });

  beforeEach(() => {
    mockQuery.mockReset();
    vi.mocked(getRSSStats).mockReset();
  });

  afterAll(async () => {
    await fastify.close();
  });

  describe('健康检查', () => {
    it('应该返回服务状态', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/health',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.status).toBe('ok');
      expect(body.version).toBe('3.0.0');
      expect(body.services).toBeDefined();
    });
  });

  describe('RSS 接口', () => {
    it('应该获取 RSS 源列表', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/rss/sources',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body).toEqual({
        total: 1,
        sources: [{
          id: 'tech', name: 'Tech News', category: 'technology',
          categoryName: '科技', priority: 'P1', updateInterval: 60,
        }],
      });
    });

    it('应该获取 RSS 统计', async () => {
      const stats = {
        totalItems: 8, todayItems: 2, totalSources: 2, activeSources: 1,
        avgRelevance: 0.7, hotTopicsCount: 3, todayHotTopics: 1,
      };
      vi.mocked(getRSSStats).mockResolvedValueOnce(stats);

      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/rss/stats',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(stats);
    });

    it('应该获取 RSS 条目列表', async () => {
      mockRows({ id: 'item-1', tags: '["AI"]' });

      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/rss/items?limit=5',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        items: [{ id: 'item-1', tags: ['AI'] }],
        pagination: { limit: 5, offset: 0, total: 1 },
      });
      expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('FROM rss_items'), [5, 0]);
    });

    it('应该支持 RSS 搜索', async () => {
      mockRows({ id: 'item-1', tags: '["AI"]', title_sim: 0.8, content_sim: 0.5 });

      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/rss/search?q=AI',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().items).toMatchObject([{ id: 'item-1', tags: ['AI'], similarity: 0.8 }]);
      expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('FROM rss_items'), ['AI', 10]);
    });
  });

  describe('热点话题接口', () => {
    it('应该获取热点话题列表', async () => {
      mockRows({ id: 'topic-1', keywords: '["AI"]' });

      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/hot-topics?limit=5',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        topics: [{ id: 'topic-1', keywords: ['AI'] }],
        meta: { total: 1, days: 7 },
      });
      expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('FROM hot_topics'), [5]);
    });
  });

  describe('质量评估接口', () => {
    it('应该支持质量评分查询', async () => {
      mockRows({
        title: 'Tech News', relevance_score: 85, freshness_score: 90,
        credibility_score: 80, differentiation_score: 85, audience_match_score: 85,
      });

      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/quality/score?url=https://example.com',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        url: 'https://example.com',
        title: 'Tech News',
        score: {
          overall: 85,
          dimensions: { freshness: 90, credibility: 80, differentiation: 85, audienceMatch: 85 },
        },
      });
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('FROM rss_items'), ['https://example.com'],
      );
    });
  });

  describe('情感分析接口 (v3.2)', () => {
    it('应该获取市场情绪指数 MSI', async () => {
      mockRows({
        value: 61, level: 'greed', change24h: 3, positive_ratio: 0.5,
        neutral_ratio: 0.3, negative_ratio: 0.2, calculated_at: '2026-04-30T00:00:00Z',
      });

      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/sentiment/msi',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        value: 61,
        level: 'greed',
        change24h: 3,
        distribution: { positive: 0.5, neutral: 0.3, negative: 0.2 },
        calculatedAt: '2026-04-30T00:00:00Z',
      });
    });

    it('应该支持文本情感分析', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/v3/sentiment/analyze',
        payload: { text: '公司业绩大幅增长，前景光明' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.polarity).toBeDefined();
      expect(body.intensity).toBeDefined();
    });

    it('应该识别正面情感', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/v3/sentiment/analyze',
        payload: { text: '重大突破，创历史新高' },
      });

      const body = JSON.parse(response.body);
      expect(body.polarity).toBe('positive');
    });

    it('应该识别负面情感', async () => {
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/v3/sentiment/analyze',
        payload: { text: '亏损严重，市场崩盘' },
      });

      const body = JSON.parse(response.body);
      expect(body.polarity).toBe('negative');
    });
  });

  describe('智能推荐接口 (v3.1)', () => {
    it('应该获取推荐内容', async () => {
      mockRows({ id: 'item-1', score: 90, tags: '["AI"]' });

      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/recommendations?limit=5',
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        recommendations: [{ id: 'item-1', score: 90, tags: ['AI'], reason: 'Popular now' }],
        meta: { total: 1, personalized: false },
      });
      expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('FROM rss_items'), [5]);
    });
  });

  describe('API 规范', () => {
    it('所有公开接口应该返回 JSON', async () => {
      const response = await fastify.inject({
        method: 'GET',
        url: '/api/v3/health',
      });

      expect(response.headers['content-type']).toContain('application/json');
    });

    it('应该支持 CORS', async () => {
      const response = await fastify.inject({
        method: 'OPTIONS',
        url: '/api/v3/health',
        headers: {
          origin: 'https://example.com',
          'access-control-request-method': 'GET',
        },
      });

      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe('https://example.com');
      expect(response.headers['access-control-allow-credentials']).toBe('true');
    });
  });
});
