// person-llm-profile 单元测试：验证人物画像的会议发现、原料抽取（含无 parse_segments 降级）、
// 真实列名（computed_at / detected_at）与无历史记录 409 响应。
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeetingNotesEngine } from '../../../src/modules/meeting-notes/MeetingNotesEngine.js';
import { createRouter } from '../../../src/modules/meeting-notes/router.js';

const PERSON_ID = 'a2272bc7-69c0-4eff-a268-723d9c9688bd';
const MEETING_ID = '0039c32f-a228-48bc-826c-816526d9970b';
const WS_ID = '61307c1b-f493-45d2-803d-1250ad26c14c';

vi.mock('../../../src/middleware/auth.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/middleware/auth.js')>(),
  authenticate: async (request: { auth?: object }) => {
    request.auth = { via: 'session', workspace: { id: WS_ID } };
  },
}));

const guardQuery = vi.fn();
vi.mock('../../../src/db/connection.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/db/connection.js')>(),
  query: (...args: unknown[]) => guardQuery(...args),
}));

const llmGenerate = vi.fn();
const llmStreamGenerate = vi.fn();
const readFallbacksMock = vi.fn();
vi.mock('../../../src/providers/index.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/providers/index.js')>(),
  getLLMRouter: () => ({
    generate: llmGenerate,
    getProvider: (name: string) => (name === 'claude' ? { streamGenerate: llmStreamGenerate } : undefined),
  }),
}));
vi.mock('../../../src/config/personLlmFallbacks.js', () => ({
  readPersonLlmFallbackChannels: () => readFallbacksMock(),
}));

describe('GET & POST /people/:id/llm-profile', () => {
  const dbQuery = vi.fn();
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    vi.resetAllMocks();
    readFallbacksMock.mockReturnValue([]);
    guardQuery.mockResolvedValue({ rows: [{ ok: 1 }] });
    llmGenerate.mockResolvedValue({
      content: '# 丁忠宏\n\n## 7. 专家库档案\n```json\n{"expert_id":"ding-zhonghong","name":"丁忠宏"}\n```',
      model: 'test-model',
      usage: { inputTokens: 120, outputTokens: 80 },
    });
    app = Fastify();
    await app.register(createRouter({ deps: { db: { query: dbQuery } } } as unknown as MeetingNotesEngine));
  });

  afterEach(async () => {
    await app.close();
  });

  it('仅通过 mn_meeting_participants / participantOverrides 关联会议且无 parse_segments 时可生成画像', async () => {
    const sqlLog: string[] = [];
    dbQuery.mockImplementation(async (sql: string) => {
      sqlLog.push(sql);
      if (/FROM mn_people WHERE id = \$1/.test(sql)) {
        return {
          rows: [{
            id: PERSON_ID,
            canonical_name: '丁忠宏',
            aliases: [],
            role: '副行长，分管大公司板块',
            org: '江苏银行',
            metadata: {
              nameRepairProfile: {
                facts: [
                  { field: '单位', value: '江苏银行' },
                  { field: '会议所载岗位或职责', value: '副行长，分管大公司板块' },
                ],
              },
            },
          }],
        };
      }
      // 会议发现查询必须覆盖 mn_meeting_participants / mn_decisions / mn_judgments / first_seen_meeting_id / participantOverrides
      if (/JOIN assets m ON/i.test(sql)) {
        expect(sql).toMatch(/mn_meeting_participants/);
        expect(sql).toMatch(/confirmed_person_id/);
        expect(sql).toMatch(/mn_decisions/);
        expect(sql).toMatch(/mn_judgments/);
        expect(sql).toMatch(/first_seen_meeting_id/);
        expect(sql).toMatch(/participantOverrides/);
        return {
          rows: [{
            id: MEETING_ID,
            title: '2026-06-03 江苏银行与江苏省住建厅合作工作汇报会议',
            date: '2026-06-03',
            created_at: '2026-12-07T06:12:33.524Z',
          }],
        };
      }
      if (/FROM mn_meeting_participants\b/.test(sql)) {
        return {
          rows: [{
            meeting_id: MEETING_ID,
            raw_label: '丁忠宏',
            normalized_label: '丁忠宏',
            role: '出席',
            occurrences: 1,
          }],
        };
      }
      if (/FROM assets\s+WHERE id::text = ANY/i.test(sql)) {
        return {
          rows: [{
            meeting_id: MEETING_ID,
            segs: null,
            participant_overrides: { '丁忠宏': PERSON_ID },
            analysis_summary: { scqa: { answer: '双方推进城市更新项目组与建筑业金融支持。' } },
            content: [
              '# 江苏银行与江苏省住建厅合作工作汇报会议',
              '袁董事长、丁忠宏（副行长/大公司板块）、张鹏（公司部）',
              '### 说话人3 01:34',
              '丁忠宏呢，是我们副行长，负责大公司板块，长期跟厅里对接建筑业与城市更新合作。',
            ].join('\n'),
          }],
        };
      }
      return { rows: [] };
    });

    const res = await app.inject({
      method: 'POST',
      url: `/people/${PERSON_ID}/llm-profile`,
      payload: { persist: false },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.sources.meetings).toBe(1);
    expect(body.sources.segments).toBeGreaterThanOrEqual(1);
    expect(llmGenerate).toHaveBeenCalledTimes(1);

    const [userPrompt] = llmGenerate.mock.calls[0];
    expect(userPrompt).toContain('丁忠宏');
    expect(userPrompt).toContain('副行长，分管大公司板块');
    expect(userPrompt).toContain('江苏银行与江苏省住建厅合作工作汇报会议');
    expect(userPrompt).toContain('负责大公司板块');
    expect(userPrompt).toContain('双方推进城市更新项目组');
  });

  it('使用真实的数据库列名 computed_at / detected_at 查询发言质量、角色轨迹、沉默信号与缓存陈旧度', async () => {
    const sqlLog: string[] = [];
    dbQuery.mockImplementation(async (sql: string) => {
      sqlLog.push(sql);
      if (/FROM mn_people WHERE id = \$1/.test(sql) && /metadata->'llm_profile'/.test(sql)) {
        return {
          rows: [{
            canonical_name: '张三',
            profile: {
              content: '# 张三',
              model: 'test-model',
              generatedAt: '2026-12-01T00:00:00.000Z',
              sources: { meetings: 1, commitments: 0, roleTrajectory: 0, speechRows: 0, silenceRows: 0, biases: 0, segments: 0, scopeId: null },
            },
          }],
        };
      }
      if (/SELECT COUNT\(DISTINCT meeting_id\)::int AS c/i.test(sql)) {
        return { rows: [{ c: 2 }] };
      }
      if (/FROM mn_people WHERE id = \$1/.test(sql)) {
        return {
          rows: [{
            id: PERSON_ID,
            canonical_name: '张三',
            aliases: ['老张'],
            role: '负责人',
            org: '示例公司',
            metadata: {},
          }],
        };
      }
      if (/JOIN assets m ON/i.test(sql)) {
        return { rows: [{ id: MEETING_ID, title: '周会', date: '2026-12-10', created_at: '2026-12-10T00:00:00Z' }] };
      }
      if (/FROM mn_role_trajectory_points\b/.test(sql)) {
        expect(sql).toContain('detected_at');
        expect(sql).not.toContain('occurred_at');
        return { rows: [{ meeting_id: MEETING_ID, role_label: '质疑者', confidence: 0.9, detected_at: '2026-12-10T00:00:00Z' }] };
      }
      if (/FROM mn_speech_quality\b/.test(sql)) {
        expect(sql).toContain('computed_at');
        expect(sql).not.toContain('created_at');
        return { rows: [{ meeting_id: MEETING_ID, entropy_pct: 0.42, followed_up_count: 5, quality_score: 0.85, sample_quotes: ['先验证现金流再扩规模'], computed_at: '2026-12-10T00:00:00Z' }] };
      }
      if (/FROM mn_silence_signals\b/.test(sql)) {
        expect(sql).toContain('computed_at');
        expect(sql).not.toContain('created_at');
        return { rows: [{ meeting_id: MEETING_ID, topic_id: '预算', state: 'anomalous_silent', anomaly_score: 0.8, computed_at: '2026-12-10T00:00:00Z' }] };
      }
      if (/FROM mn_decisions\b/.test(sql)) {
        return { rows: [{ meeting_id: MEETING_ID, title: '先做试点', rationale: '控制现金流风险', is_current: true, created_at: '2026-12-10T00:00:00Z' }] };
      }
      if (/FROM mn_judgments\b/.test(sql)) {
        return { rows: [{ meeting_id: MEETING_ID, text: '先看留存再谈放量', domain: '增长', reuse_count: 3, created_at: '2026-12-10T00:00:00Z' }] };
      }
      if (/FROM mn_open_questions\b/.test(sql)) {
        return { rows: [{ meeting_id: MEETING_ID, text: '渠道返点上限是多少？', status: 'open', times_raised: 2 }] };
      }
      if (/FROM assets\s+WHERE id::text = ANY/i.test(sql)) {
        return {
          rows: [{
            meeting_id: MEETING_ID,
            segs: null,
            participant_overrides: { '说话人 4': PERSON_ID },
            analysis_summary: null,
            content: '### 说话人4 02:10\n我们先把核心客户的回款周期压缩到三十天以内，再去谈新区域扩张。',
          }],
        };
      }
      return { rows: [] };
    });

    const getRes = await app.inject({ method: 'GET', url: `/people/${PERSON_ID}/llm-profile` });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().meetingsSinceCache).toBe(2);
    const cacheSql = sqlLog.find((s) => /COUNT\(DISTINCT meeting_id\)/i.test(s))!;
    expect(cacheSql).not.toContain('occurred_at');
    expect(cacheSql).toContain('mn_meeting_participants');

    const postRes = await app.inject({ method: 'POST', url: `/people/${PERSON_ID}/llm-profile`, payload: {} });
    expect(postRes.statusCode).toBe(200);
    const body = postRes.json();
    expect(body.sources).toMatchObject({
      meetings: 1,
      roleTrajectory: 1,
      speechRows: 1,
      silenceRows: 1,
      segments: 1,
    });
    const [userPrompt] = llmGenerate.mock.calls[0];
    expect(userPrompt).toContain('质疑者');
    expect(userPrompt).toContain('先做试点');
    expect(userPrompt).toContain('先看留存再谈放量');
    expect(userPrompt).toContain('渠道返点上限是多少？');
    expect(userPrompt).toContain('我们先把核心客户的回款周期压缩到三十天以内');
  });

  it('全表无任何关联会议时返回 409 且带 code=NO_HISTORY', async () => {
    dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM mn_people WHERE id = \$1/.test(sql)) {
        return {
          rows: [{ id: PERSON_ID, canonical_name: '新人物', aliases: [], role: null, org: null, metadata: {} }],
        };
      }
      return { rows: [] };
    });

    const res = await app.inject({ method: 'POST', url: `/people/${PERSON_ID}/llm-profile`, payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: 'NO_HISTORY',
      code: 'NO_HISTORY',
    });
    expect(llmGenerate).not.toHaveBeenCalled();
  });

  it('POST /people/:id/llm-profile/stream 按 SSE 推送 meta、delta、done', async () => {
    dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM mn_people WHERE id = \$1/.test(sql)) {
        return { rows: [{ id: PERSON_ID, canonical_name: '刘静', aliases: [], role: '顾问', org: '示例', metadata: {} }] };
      }
      if (/JOIN assets m ON/i.test(sql)) {
        return { rows: [{ id: MEETING_ID, title: '评审会', date: '2026-12-10', created_at: '2026-12-10T00:00:00Z' }] };
      }
      return { rows: [] };
    });
    llmStreamGenerate.mockImplementation(async function* () {
      yield { type: 'content', delta: '# 刘静\n\n' };
      yield { type: 'content', delta: '## 1. 决策风格' };
      yield { type: 'done', model: 'glm-5.3-flash' };
    });

    const res = await app.inject({
      method: 'POST',
      url: `/people/${PERSON_ID}/llm-profile/stream`,
      payload: { persist: false },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toContain('event: meta');
    expect(res.body).toContain('event: delta');
    expect(res.body).toContain('# 刘静');
    expect(res.body).toContain('event: done');
    expect(res.body).toContain('glm-5.3-flash');
    expect(llmStreamGenerate).toHaveBeenCalledTimes(1);
    expect(llmGenerate).not.toHaveBeenCalled();
  });

  it('POST /people/:id/llm-profile/stream 流中途出错发 error 事件；无历史记录直接返回 409', async () => {
    dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM mn_people WHERE id = \$1/.test(sql)) {
        return { rows: [{ id: PERSON_ID, canonical_name: '空人物', aliases: [], role: null, org: null, metadata: {} }] };
      }
      return { rows: [] };
    });
    const noHistory = await app.inject({
      method: 'POST',
      url: `/people/${PERSON_ID}/llm-profile/stream`,
      payload: {},
    });
    expect(noHistory.statusCode).toBe(409);
    expect(noHistory.json()).toMatchObject({ code: 'NO_HISTORY' });

    dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM mn_people WHERE id = \$1/.test(sql)) {
        return { rows: [{ id: PERSON_ID, canonical_name: '刘静', aliases: [], role: null, org: null, metadata: {} }] };
      }
      if (/JOIN assets m ON/i.test(sql)) {
        return { rows: [{ id: MEETING_ID, title: '评审会', date: '2026-12-10', created_at: '2026-12-10T00:00:00Z' }] };
      }
      return { rows: [] };
    });
    llmStreamGenerate.mockImplementation(async function* () {
      yield { type: 'content', delta: '# 刘静' };
      throw new Error('Claude stream error: 429 rate_limit');
    });

    const errRes = await app.inject({
      method: 'POST',
      url: `/people/${PERSON_ID}/llm-profile/stream`,
      payload: {},
    });
    expect(errRes.statusCode).toBe(200);
    expect(errRes.body).toContain('event: error');
    expect(errRes.body).toContain('LLM_UNAVAILABLE');
    expect(errRes.body).toContain('429 rate_limit');
  });

  it('PUT /people/:id/llm-profile 直接落库已生成画像，不再重跑 LLM', async () => {
    dbQuery.mockImplementation(async (sql: string) => {
      if (/SELECT id FROM mn_people WHERE id = \$1/.test(sql)) return { rows: [{ id: PERSON_ID }] };
      return { rows: [] };
    });

    const res = await app.inject({
      method: 'PUT',
      url: `/people/${PERSON_ID}/llm-profile`,
      payload: { content: '# 刘静\n正文', model: 'glm-5.3-flash', generatedAt: '2026-12-15T00:00:00Z' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, generatedAt: '2026-12-15T00:00:00Z' });
    expect(dbQuery.mock.calls.some(([sql]) => /UPDATE mn_people/.test(sql))).toBe(true);
    expect(llmGenerate).not.toHaveBeenCalled();
    expect(llmStreamGenerate).not.toHaveBeenCalled();
  });

  it('主通道 429 时流式自动切 Bella，Bella 失败再切 DeepSeek 官方并推 fallback + done 事件', async () => {
    dbQuery.mockImplementation(async (sql: string) => {
      if (/FROM mn_people WHERE id = \$1/.test(sql)) {
        return { rows: [{ id: PERSON_ID, canonical_name: '测试人物', aliases: [], role: null, org: null, metadata: {} }] };
      }
      if (/JOIN assets m ON/i.test(sql)) {
        return { rows: [{ id: MEETING_ID, title: '评审会', date: '2026-12-10', created_at: '2026-12-10T00:00:00Z' }] };
      }
      return { rows: [] };
    });
    llmStreamGenerate.mockImplementation(async function* () {
      throw new Error('Claude stream error: 429 {"error":{"code":"1302"}}');
    });
    readFallbacksMock.mockReturnValue([
      {
        id: 'bella',
        label: 'Bella 网关',
        url: 'http://127.0.0.1:18900/v1/chat/completions',
        apiKey: 'bk',
        model: 'deepseek-v4.1-flash',
        disableThinking: true,
      },
      {
        id: 'deepseek',
        label: 'DeepSeek 官方',
        url: 'https://api.deepseek.com/v1/chat/completions',
        apiKey: 'dk',
        model: 'deepseek-chat',
        disableThinking: false,
      },
    ]);

    const enc = new TextEncoder();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('18900')) {
        return new Response('bad gateway', { status: 502 });
      }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode('data: {"model":"deepseek-chat","choices":[{"delta":{"content":"# 测试人物\\n\\n"}}]}\n'));
          controller.enqueue(enc.encode('data: {"model":"deepseek-chat","choices":[{"delta":{"content":"来自备用通道"}}]}\n'));
          controller.enqueue(enc.encode('data: [DONE]\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });

    try {
      const res = await app.inject({
        method: 'POST',
        url: `/people/${PERSON_ID}/llm-profile/stream`,
        payload: { persist: false },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('event: fallback');
      expect(res.body).toContain('429 速率限制');
      expect(res.body).toContain('Bella 网关');
      expect(res.body).toContain('DeepSeek 官方');
      expect(res.body).toContain('来自备用通道');
      expect(res.body).toContain('event: done');
      expect(res.body).toContain('deepseek-chat');
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
