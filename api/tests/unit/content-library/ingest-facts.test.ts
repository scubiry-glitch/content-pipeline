/**
 * ADR-006 P0.7 · App 2 content_facts 唯一写入接口 (ingestFacts) 与 App 1 改造等价性快照测试
 */
import { describe, it, expect, vi } from 'vitest';
import { ingestFacts } from '../../../src/modules/content-library/index.js';
import {
  persistClaudeFacts,
  withFactsSource,
} from '../../../src/modules/meeting-notes/runs/persistClaudeFacts.js';
import { persistStage3, emptyStage3Output, stableNodeId } from '../../../src/modules/meeting-notes/runs/staged/stage3.js';
import { STAGE3_PROMPT_VERSION } from '../../../src/modules/meeting-notes/runs/staged/prompts/interpret.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const MEETING_ID = '11111111-1111-1111-1111-111111111111';

function createRecorderDb(opts: { deletedRows?: number; failOn?: RegExp } = {}) {
  const calls: Array<{ sql: string; params: any[] }> = [];
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    calls.push({ sql, params });
    if (opts.failOn && opts.failOn.test(sql)) {
      throw new Error('simulated db error');
    }
    if (/DELETE FROM content_facts/.test(sql)) {
      const n = opts.deletedRows ?? 0;
      return { rows: Array.from({ length: n }, (_, i) => ({ id: `del-${i}` })), rowCount: n };
    }
    return { rows: [], rowCount: 1 };
  });
  return { db: { query }, calls };
}

describe('content-library · ingestFacts', () => {
  it('批内去重、空三元组跳过、confidence 限幅、实体解析与来源标注', async () => {
    const { db, calls } = createRecorderDb({ deletedRows: 2 });
    const entities: Record<string, string> = { 华东项目: 'ent-1', 美租: 'ent-2' };

    const res = await ingestFacts(
      db,
      WS,
      [
        { subject: '华东项目', predicate: '对标', object: '美租', confidence: 1.8, quote: '原文引用' },
        // 大小写与多余空白归一化后与上一条重复 → 去重跳过
        { subject: ' 华东项目 ', predicate: '对标', object: '美租', confidence: 0.7 },
        // 缺主语 → 跳过
        { subject: '   ', predicate: '对标', object: '美租' },
        { subject: '华东项目', predicate: '目标', object: '三城试点', confidence: -0.5 },
      ],
      {
        assetId: MEETING_ID,
        sourceTag: 'custom_source',
        resolveEntityId: (name) => entities[name] ?? null,
        baseContext: { meetingId: MEETING_ID },
      },
    );

    expect(res).toEqual({ inserted: 2, deleted: 2, skipped: 2, errors: [] });

    const del = calls.find((c) => /DELETE FROM content_facts/.test(c.sql));
    expect(del).toBeTruthy();
    expect(del!.params).toEqual([MEETING_ID, 'custom_source']);

    const inserts = calls.filter((c) => /INSERT INTO content_facts/.test(c.sql));
    expect(inserts).toHaveLength(2);
    expect(inserts[0].params.slice(0, 4)).toEqual([MEETING_ID, '华东项目', '对标', '美租']);
    expect(JSON.parse(inserts[0].params[4])).toEqual({
      meetingId: MEETING_ID,
      source: 'custom_source',
      quote: '原文引用',
      subjectEntityId: 'ent-1',
      objectEntityId: 'ent-2',
    });
    expect(inserts[0].params[5]).toBe(1);
    expect(inserts[1].params[5]).toBe(0);
  });

  it('replaceSourceTags=[] 时不删旧行；错误时记录 errors 不抛出', async () => {
    const { db, calls } = createRecorderDb({ failOn: /INSERT INTO content_facts/ });
    const res = await ingestFacts(
      db,
      WS,
      [{ subject: 'A', predicate: 'B', object: 'C' }],
      { assetId: MEETING_ID, sourceTag: 'append_only', replaceSourceTags: [] },
    );
    expect(calls.some((c) => /DELETE FROM content_facts/.test(c.sql))).toBe(false);
    expect(res.inserted).toBe(0);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toMatch(/simulated db error/);
  });
});

describe('P0.7 改造等价性快照 · legacy persistClaudeFacts', () => {
  it('默认 claude_cli 与 API Oneshot 覆盖写入与改造前完全等价', async () => {
    const { db, calls } = createRecorderDb({ deletedRows: 3 });

    const res1 = await persistClaudeFacts(
      { db } as any,
      MEETING_ID,
      [
        {
          subject: '三城试点',
          predicate: '预计单房成本下降',
          object: '15%',
          confidence: 0.85,
          taxonomy_code: 'INVALID_CODE',
          context: { quote: '单房成本可降15%' },
        },
        {
          subject: '',
          predicate: '忽略',
          object: '空主语',
        },
      ],
      WS,
    );

    expect(res1).toEqual({ inserted: 1, deleted: 3 });
    const del1 = calls.find((c) => /DELETE FROM content_facts/.test(c.sql))!;
    expect(del1.params).toEqual([MEETING_ID, ['claude_cli', 'API Oneshot']]);

    const ins1 = calls.filter((c) => /INSERT INTO content_facts/.test(c.sql));
    expect(ins1).toHaveLength(1);
    expect({
      asset_id: ins1[0].params[0],
      subject: ins1[0].params[1],
      predicate: ins1[0].params[2],
      object: ins1[0].params[3],
      context: JSON.parse(ins1[0].params[4]),
      confidence: ins1[0].params[5],
    }).toMatchInlineSnapshot(`
      {
        "asset_id": "11111111-1111-1111-1111-111111111111",
        "confidence": 0.85,
        "context": {
          "meetingId": "11111111-1111-1111-1111-111111111111",
          "quote": "单房成本可降15%",
          "source": "claude_cli",
          "taxonomy_code": "E99.OTHER",
        },
        "object": "15%",
        "predicate": "预计单房成本下降",
        "subject": "三城试点",
      }
    `);

    calls.length = 0;
    const res2 = await withFactsSource('API Oneshot', () =>
      persistClaudeFacts({ db } as any, MEETING_ID, [
        { subject: '美租', predicate: '状态', object: '暂停续约', confidence: 0.9 },
      ]),
    );
    expect(res2.inserted).toBe(1);
    const ins2 = calls.find((c) => /INSERT INTO content_facts/.test(c.sql))!;
    expect(JSON.parse(ins2.params[4])).toMatchObject({
      meetingId: MEETING_ID,
      source: 'API Oneshot',
      quote: null,
      taxonomy_code: 'E99.OTHER',
    });
  });
});

describe('P0.7 改造等价性快照 · staged Stage 3', () => {
  it('Stage 3 facts 经 ingestFacts 写入的 id、SPO、context 与改造前完全等价', async () => {
    const { db, calls } = createRecorderDb();
    const out = emptyStage3Output();
    out.facts = [
      {
        subject: { name: '华东项目', refId: 'E:1' },
        predicate: '竞争对手',
        object: { name: '美租', refId: 'E:2' },
        confidence: 0.78,
        anchorTurns: [4, 5],
        quote: '华东项目主要面对美租',
      },
    ];

    const persisted = await persistStage3(
      { db: db as any },
      {
        meetingId: MEETING_ID,
        workspaceId: WS,
        runId: 'run-p07',
        out,
        okBranches: new Set(['knowledge']),
        relations: [],
        skeletonIds: {},
        stage0: {
          people: [],
          entities: [],
          turns: [],
          refMap: {
            people: {},
            entities: {
              'E:1': 'ent-east',
              'E:2': 'ent-meizu',
            },
          },
        } as any,
      },
    );

    expect(persisted.items.facts).toBe(1);
    const del = calls.find((c) => /DELETE FROM content_facts/.test(c.sql))!;
    expect(del.params).toEqual([MEETING_ID, 'staged']);

    const ins = calls.find((c) => /INSERT INTO content_facts/.test(c.sql))!;
    expect(ins.sql).toMatch(/ON CONFLICT \(id\) DO NOTHING/);
    const expectedId = stableNodeId(MEETING_ID, 'fact', '华东项目|竞争对手|美租', 4);
    expect({
      id: ins.params[0],
      asset_id: ins.params[1],
      subject: ins.params[2],
      predicate: ins.params[3],
      object: ins.params[4],
      context: JSON.parse(ins.params[5]),
      confidence: ins.params[6],
    }).toEqual({
      id: expectedId,
      asset_id: MEETING_ID,
      subject: '华东项目',
      predicate: '竞争对手',
      object: '美租',
      context: {
        stage: STAGE3_PROMPT_VERSION,
        runId: 'run-p07',
        meetingId: MEETING_ID,
        source: 'staged',
        anchorTurns: [4, 5],
        quote: '华东项目主要面对美租',
        subjectEntityId: 'ent-east',
        objectEntityId: 'ent-meizu',
      },
      confidence: 0.78,
    });
  });
});

it('稳定 ID 冲突未写入的事实记为跳过', async () => {
  const db = { query: async () => ({ rows: [], rowCount: 0 }) };
  const result = await ingestFacts(db, WS, [
    { id: MEETING_ID, subject: '青禾剧社', predicate: '确认', object: '汇演档期' },
  ], { assetId: MEETING_ID, sourceTag: 'staged', replaceSourceTags: [] });
  expect(result).toEqual({ inserted: 0, skipped: 1, deleted: 0, errors: [] });
});
