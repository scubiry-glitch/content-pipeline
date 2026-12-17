import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  BELLA_WORKERS,
  SONG_CARD_ART_STYLE,
  composeMomentCardScene,
  createRemoteQueueMomentRenderer,
  ensureMomentCardArt,
} from '../../../src/modules/content-library/moments/cardArt.js';

const ws = '35c6d155-da46-4630-a813-2b2f04f4f8a6';
const momentId = '11111111-1111-4111-8111-111111111111';
const rev = 'a'.repeat(64);
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGMQMgmrmLUHAAYnAmsO3tV6AAAAAElFTkSuQmCC';

describe('一笺一画：按内容提炼脱敏宋画意象并缓存单卡配画', () => {
  it('画风放宽：允许远景小小身影或背影，不再一概无人物；文字题跋水印照禁', () => {
    expect(SONG_CARD_ART_STYLE).toContain('远景小小身影或背影');
    expect(SONG_CARD_ART_STYLE).toContain('不刻画面目');
    expect(SONG_CARD_ART_STYLE).not.toContain('无人物');
    expect(SONG_CARD_ART_STYLE).toMatch(/文字|题跋|水印/u);
  });

  it('主客对坐、远客身影类定制画意照常进入提示词并保留原有构图约束', () => {
    const custom = '粉墙月洞门内的庭院，石案两侧主客两个身影相对而坐，案上双盏青瓷茶瓯热气微升，旁植芭蕉与太湖石，午后暖金微光';
    const scene = composeMomentCardScene({
      kind: 'echo',
      title: '他们为什么而来',
      quote: '真正留住人的是产品。',
      body: '把视线挪到对方那一侧。',
      customScene: custom,
    });
    expect(scene).toContain(custom);
    expect(scene).toMatch(/一近一远、虚实对照/u);
    expect(scene).not.toMatch(/[A-Za-z0-9]/u);
  });

  it('不同内容的信笺提炼出不同的宋画器物与空间意象，且绝不泄露机构名、人名或数字', () => {
    const portalScene = composeMomentCardScene({
      kind: 'echo',
      title: '一念之辨',
      quote: '一句话概括：AI信用卡不是单一卡产品，而是江苏银行AI生态服务的前台入口。',
      body: '前一半是惯性，后一半才是真正的落点。',
    });
    const ledgerScene = composeMomentCardScene({
      kind: 'letter',
      title: '留待时间对账',
      quote: '证伪条件：2026年报行业个贷增速回升至2%以上、且江苏银行零售占比回升，则本文结构拐点判断错。',
      body: '把今天的判断封存起来，等走到验证节点再拆开对照。',
    });
    const boundaryScene = composeMomentCardScene({
      kind: 'echo',
      title: '立住的边界',
      quote: '机器可以执行，但不能成为责任终点。',
      body: '拿它去量眼下的事，哪一步最该守住分寸？',
    });
    const sailScene = composeMomentCardScene({
      kind: 'highlight',
      title: '往前走了一步',
      quote: '青年卡；Slogan「见世界，见成长」；2026-06-25 正式上线。',
      body: '是哪一个小小的动作，让事情从那时起有了变化？',
    });

    expect(new Set([portalScene, ledgerScene, boundaryScene, sailScene]).size).toBe(4);
    expect(portalScene).toMatch(/洞门|门/u);
    expect(ledgerScene).toMatch(/天平|算册|漏刻/u);
    expect(boundaryScene).toMatch(/印|界尺|齿轮/u);
    expect(sailScene).toMatch(/舟|帆/u);

    for (const s of [portalScene, ledgerScene, boundaryScene, sailScene]) {
      expect(s).not.toMatch(/江苏银行|信用卡|2026|2%|AI|Slogan|\d/iu);
    }
  });

  it('签约协作、旅居城市、权益打磨与分歧对弈各命中专属意象，且不出现季节自相矛盾', () => {
    const treatyScene = composeMomentCardScene({
      kind: 'highlight',
      title: '拿下的这一城',
      quote: '第一就是强化沟通协作，今天签约了是一个新的起点，我们双方的团队就保持了很好的沟通。',
      body: '把这一步单独留出来。',
    });
    const resortScene = composeMomentCardScene({
      kind: 'highlight',
      title: '山海之间',
      quote: '把贵阳做成全国旅居产业的第一个样板城市。',
      body: '一步步立起来。',
    });
    const craftScene = composeMomentCardScene({
      kind: 'echo',
      title: '两步对调，先坏哪环',
      quote: '优惠力度直接决定参与意愿，权益设计应先把看得见的便宜做实。',
      body: '先让人看到实在好处。',
    });
    const debateScene = composeMomentCardScene({
      kind: 'letter',
      title: '留给时间裁判的分歧',
      quote: '两派观点各执一词，一方不同意发券，另一方坚持推进。',
      body: '留给结果检验。',
    });

    expect(treatyScene).toMatch(/盟书|朱红方印|玉玦|卷轴/u);
    expect(treatyScene).not.toMatch(/绣眼鸟|嫩绿新芽/u);
    expect(resortScene).toMatch(/山水|亭台|石桥|渡口|院落/u);
    expect(craftScene).toMatch(/汝窑|白瓷|描金|釉色/u);
    expect(debateScene).toMatch(/棋局|手卷|沙漏/u);

    for (const s of [treatyScene, resortScene, craftScene, debateScene]) {
      expect(s).not.toMatch(/春[^。]*[秋冬]|[秋冬][^。]*春/u);
      expect(s).not.toMatch(/[A-Za-z0-9]/u);
    }
  });

  it('存在合法的模型定制画意 customScene 时优先采用并触发旧兜底画更新，非法画意自动回退本地规则', async () => {
    const custom = '敞轩乌木案上一卷朱红方印盟书与两盏清茶并置，窗外远山如洗';
    const scene = composeMomentCardScene({
      kind: 'highlight',
      title: '拿下的这一城',
      quote: '今天签约了是一个新的起点。',
      body: '记下这一步。',
      customScene: custom,
    });
    expect(scene).toContain(custom);

    const fallback = composeMomentCardScene({
      kind: 'highlight',
      title: '拿下的这一城',
      quote: '今天签约了是一个新的起点。',
      body: '记下这一步。',
      customScene: '某银行大厦里两个人物拿着2026年合同合影',
    });
    expect(fallback).not.toContain('银行');
    expect(fallback).not.toContain('人物');
    expect(fallback).toMatch(/盟书|玉玦|卷轴/u);

    const renderer = {
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      render: vi.fn(async () => ({ mimeType: 'image/png' as const, data: png })),
    };
    const staleCacheDb = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('SELECT mime_type')) {
          return {
            rows: [{ mime_type: 'image/png', image_data: Buffer.from(png, 'base64'), scene_prompt: '春雨初霁，旧兜底图' }],
          };
        }
        if (sql.includes('INSERT INTO kernel_egress_audit')) return { rows: [{ id: 'audit-upgrade-1' }] };
        if (sql.includes('INSERT INTO cl_moment_card_art')) return { rows: [{ moment_id: momentId }] };
        return { rows: [] };
      }),
    };
    const upgraded = await ensureMomentCardArt(staleCacheDb, {
      workspaceId: ws,
      momentId,
      sourceRevision: rev,
      kind: 'highlight',
      title: '拿下的这一城',
      quote: '今天签约了是一个新的起点。',
      body: '记下这一步。',
      customScene: custom,
      renderer,
    });
    expect(upgraded?.cached).toBe(false);
    expect(upgraded?.scenePrompt).toContain(custom);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(readFileSync(new URL('../../../src/db/ensureKnowledgeSchema.ts', import.meta.url), 'utf8')).toContain('044-moment-art-scene.sql');
  });

  it('命中同版本缓存时直接复用，未命中时先写外发门禁审计再调渲染器并落库 cl_moment_card_art', async () => {
    const cachedDb = {
      query: vi.fn(async () => ({
        rows: [{ mime_type: 'image/png', image_data: Buffer.from(png, 'base64'), scene_prompt: '旧意象' }],
      })),
    };
    const renderer = {
      destination: 'https://bella-openapi.ke.com/v1/images/generations',
      render: vi.fn(async () => ({ mimeType: 'image/png' as const, data: png })),
    };

    const hit = await ensureMomentCardArt(cachedDb, {
      workspaceId: ws,
      momentId,
      sourceRevision: rev,
      kind: 'echo',
      title: '立住的边界',
      quote: '机器可以执行，但不能成为责任终点。',
      body: '守住分寸。',
      renderer,
    });
    expect(hit?.cached).toBe(true);
    expect(renderer.render).not.toHaveBeenCalled();

    const events: string[] = [];
    const missDb = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        expect(params?.[0]).toBe(ws);
        if (sql.includes('SELECT mime_type')) return { rows: [] };
        if (sql.includes('INSERT INTO kernel_egress_audit')) {
          events.push('gate');
          return { rows: [{ id: 'audit-art-1' }] };
        }
        if (sql.includes('INSERT INTO cl_moment_card_art')) {
          events.push('save');
          return { rows: [{ moment_id: momentId }] };
        }
        return { rows: [] };
      }),
    };

    const fresh = await ensureMomentCardArt(missDb, {
      workspaceId: ws,
      momentId,
      sourceRevision: rev,
      kind: 'echo',
      title: '立住的边界',
      quote: '机器可以执行，但不能成为责任终点。',
      body: '守住分寸。',
      renderer,
    });
    expect(fresh?.cached).toBe(false);
    expect(events).toEqual(['gate', 'save']);
    expect(renderer.render).toHaveBeenCalledWith(SONG_CARD_ART_STYLE, expect.stringContaining('印'));
  });

  it('火山远程节点在线时通过 content_infographic_jobs 队列委派出图并取回缓存结果', async () => {
    const db = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM content_model_job_cache') && db.query.mock.calls.length === 1) {
          return { rows: [] };
        }
        if (sql.includes("status IN ('queued', 'running')")) return { rows: [] };
        if (sql.includes('INSERT INTO content_infographic_jobs')) return { rows: [{ id: 'job-1' }] };
        if (sql.includes('SELECT status, error_message')) return { rows: [{ status: 'succeeded' }] };
        if (sql.includes('FROM content_model_job_cache')) {
          return { rows: [{ output: JSON.stringify({ mimeType: 'image/png', data: png }) }] };
        }
        return { rows: [] };
      }),
    };
    const remote = createRemoteQueueMomentRenderer(db, {
      workspaceId: ws,
      momentId,
      actorId: 'test',
      pollIntervalMs: 5,
      timeoutMs: 500,
    });
    const img = await remote.render(SONG_CARD_ART_STYLE, '江南院落老桂树');
    expect(img).toEqual({ mimeType: 'image/png', data: png });
  });

  it('043-moment-card-art.sql 已纳入启动迁移并启用强制 RLS', () => {
    const read = (p: string) => readFileSync(new URL('../../../src/' + p, import.meta.url), 'utf8');
    expect(read('db/ensureKnowledgeSchema.ts')).toContain('043-moment-card-art.sql');
    const sql = read('modules/content-library/migrations/043-moment-card-art.sql');
    expect(sql).toContain('ALTER TABLE cl_moment_card_art FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('CREATE POLICY ws_isolation ON cl_moment_card_art');
  });
});

describe('一笺一画：任一能连 Bella 的节点出图', () => {
  it('本机不在出图节点之列', () => {
    expect(BELLA_WORKERS).toContain('volcano-beijing');
    expect(BELLA_WORKERS).toContain('cloud-worker-14');
    expect(BELLA_WORKERS).not.toContain('local-mac');
  });
  it('远程排队不指定节点', async () => {
    const calls: Array<[string, unknown[] | undefined]> = [];
    const db = { query: vi.fn(async (sql: string, params?: unknown[]) => {
      calls.push([sql, params]);
      if (sql.includes('INSERT INTO content_infographic_jobs')) return { rows: [{ id: 'j1' }] };
      if (sql.includes('SELECT status')) return { rows: [{ status: 'failed', error_message: 'x' }] };
      return { rows: [] };
    }) };
    const r = createRemoteQueueMomentRenderer(db as never, { workspaceId: 'w', momentId: 'm', actorId: 'a', pollIntervalMs: 1, timeoutMs: 50 });
    await expect(r.render('风格', '画意')).rejects.toThrow();
    const insert = calls.find(([sql]) => sql.includes('INSERT INTO content_infographic_jobs'))![0];
    expect(insert).toMatch(/'queued', NULL, NULL\)/u);
  });
});
