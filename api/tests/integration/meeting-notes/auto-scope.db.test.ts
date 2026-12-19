import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { ingestFacts } from '../../../src/modules/content-library/index.js';
import { captureFactSpans, restoreFactSpans } from '../../../src/modules/meeting-notes/runs/staged/factSpans.js';
import { readCaptured } from '../../../src/modules/meeting-notes/scope/deliveryScopes.js';
import { snapshotFactWork } from '../../../src/modules/meeting-notes/runs/staged/stageFactWork.js';
import { captureOverflow } from '../../../src/modules/meeting-notes/runs/staged/actionOverflow.js';
import { snapshotActions } from '../../../src/modules/meeting-notes/runs/staged/actionVersion.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  takeMandates,
  snapshotMandates,
} from '../../../src/modules/meeting-notes/runs/staged/stageMandates.js';
import { classifyIntake, registerFailedIntake } from '../../../src/modules/meeting-notes/scope/intakeScope.js';
import { enqueueScopeFeedback, registerScopeFeedback, runScopeSuggestAll } from '../../../src/modules/meeting-notes/scope/suggestTriggers.js';
import { ScopeService } from '../../../src/modules/meeting-notes/scope/scopeService.js';
import { acceptScopeSuggestion, rejectScopeSuggestion } from '../../../src/modules/meeting-notes/scope/suggestRepository.js';
import { readGrowthInputs } from '../../../src/modules/meeting-notes/scope/subjectGrowth.js';
import { reconcileTags } from '../../../src/modules/meeting-notes/scope/autoScope.js';

it('双跑迁移、范围回标、跨工作区隔离、人工排除和来源撤回', async () => {
  const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
  await db.connect();
  const w = randomUUID(),
    other = randomUUID(),
    a = randomUUID(),
    b = randomUUID();
  try {
    await db.query('BEGIN');
    const schema = 'adr008_' + randomUUID().replaceAll('-', '');
    await db.query('CREATE SCHEMA ' + schema + ';SET LOCAL search_path=' + schema + ',pg_catalog');
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [w]);
    await db.query(`CREATE TABLE workspaces(id uuid primary key,settings jsonb DEFAULT '{"storylineAutomation":{"scopes":true,"backfill":true,"intake":true}}');
 CREATE TABLE mn_runs(id uuid,workspace_id uuid,scope_kind text,scope_id uuid,module text,state text,metadata jsonb,finished_at timestamptz);
 CREATE TABLE assets(id text primary key,workspace_id uuid,title text,content text,confidentiality text default 'internal',metadata jsonb default '{}',is_hidden boolean,is_deleted boolean,created_at timestamptz default now());
 CREATE VIEW v_mn_meeting AS SELECT id,workspace_id,title,now() AS meeting_date FROM assets;
 CREATE TABLE mn_scope_extractions(workspace_id uuid,meeting_id uuid,names jsonb,fingerprint text);
 CREATE TABLE kernel_registry_entries(id uuid,workspace_id uuid,name text,state text,kind text,role text,external_key text,merged_into uuid,created_at timestamptz default now(),
   name_key text GENERATED ALWAYS AS (lower(trim(name))) STORED);
 CREATE TABLE mn_people(workspace_id uuid,canonical_name text,aliases text[],metadata jsonb);
 CREATE TABLE mn_meeting_same_as(workspace_id uuid,meeting_id uuid,canonical_meeting_id uuid);
 CREATE TABLE content_entities(id uuid PRIMARY KEY,entity_type text,canonical_name text,aliases text[]);
 CREATE TABLE content_facts(id uuid PRIMARY KEY,asset_id text,subject text,
      predicate text,object text,context jsonb,confidence real,is_current boolean,
      created_at timestamptz DEFAULT now(),superseded_by uuid);
 CREATE TABLE kernel_registry_aliases(entry_id uuid,workspace_id uuid,alias text,
   alias_key text GENERATED ALWAYS AS (lower(trim(alias))) STORED);
 CREATE TABLE mn_scopes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),kind text,workspace_id uuid,name text,description text,parent_scope_id uuid,entity_id uuid,created_at timestamptz DEFAULT now(),slug text UNIQUE,metadata jsonb,status text DEFAULT 'active',dirty_at timestamptz,dirty_reason text);
 CREATE TABLE mn_scope_members(scope_id uuid,meeting_id uuid,workspace_id uuid,reason text,bound_by uuid,bound_at timestamptz default now(),primary key(scope_id,meeting_id));`);
    await db.query('INSERT INTO workspaces(id) VALUES ($1),($2)', [w, other]);
    const migrate = (f: string) =>
      db.query(readFileSync('src/modules/meeting-notes/migrations/' + f + '.sql', 'utf8'));
    for (const f of [
      '027-scope-one-per-kind',
      '049-scope-client-multi-bind',
      '050-scope-suggestions',
      '061-scope-automation',
      '061-scope-automation',
    ])
      await migrate(f);
    const insert = (id: string, ws: string) =>
      db.query(
        "INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'星港项目','合作方：青屿社、远山集团')",
        [id, ws],
      );
    await insert(a, w);
    await insert(randomUUID(), other);
    expect((await reconcileTags(db, w)).added).toBe(0);
    await insert(b, w);
    // Two copies must not create an automatic group. Only a separate meeting can.
    expect((await reconcileTags(db, w)).added).toBe(0);
    await db.query("UPDATE assets SET content=content||'。复核次月运输计划。' WHERE workspace_id=$1 AND id=$2", [w,b]);
    expect((await reconcileTags(db, w)).added).toBe(6);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    const project = (await db.query("SELECT id FROM mn_scopes WHERE workspace_id=$1 AND kind='project'", [w]))
      .rows[0].id;
    // Classification runs in the same workspace transaction before any successful analysis.
    const incoming = randomUUID();
    await insert(incoming, w);
    await db.query("UPDATE assets SET created_at=now()+interval '1 second' WHERE id=$1", [incoming]);
    for (let n = 0; n < 2; n++) {
      await classifyIntake(w, [incoming], (_ws, fn) => fn(db));
      expect((await db.query('SELECT * FROM mn_scope_members WHERE workspace_id=$1', [w])).rowCount).toBe(9);
      expect(
        (
          await db.query(
            "SELECT * FROM mn_scope_tag_events WHERE meeting_id=$1 AND evidence->>'trigger'='intake'",
            [incoming],
          )
        ).rowCount,
      ).toBe(3);
    }
    // Same-scope approval must supersede the automation reason before a subsequent reconciliation.
    await db.query('CREATE VIEW _shared_workspace_ids AS SELECT id FROM workspaces WHERE false');
    const outboxSchema = readFileSync('src/db/migrations/045-kernel-outbox.sql', 'utf8')
      .replace(/^BEGIN;$/m, '')
      .replace(/^COMMIT;$/m, '');
    await db.query(outboxSchema);
    await db.query('SAVEPOINT explicit_confirmation');
    const selected = randomUUID(),
      actor = randomUUID(),
      refused = randomUUID();
    const client = (
      await db.query("SELECT id FROM mn_scopes WHERE workspace_id=$1 AND kind='client' LIMIT 1", [w])
    ).rows[0].id;
    await db.query(
      `INSERT INTO mn_scope_suggestions(id,workspace_id,meeting_id,scope_id,scope_kind,rank,score,source)
      VALUES($1,$2,$3,$4,'project',1,1,'manual'),($5,$2,$3,$6,'client',1,1,'manual')`,
      [selected, w, incoming, project, refused, client],
    );
    await acceptScopeSuggestion(db, new ScopeService({ db } as never), w, selected, actor);
    await rejectScopeSuggestion(db, w, refused, actor);
    await enqueueScopeFeedback(db, w);
    const events = async () =>
      (await db.query('SELECT type,payload FROM kernel_outbox WHERE workspace_id=$1', [w])).rows;
    expect(await events()).toEqual([{ type: 'mn.scope.feedback', payload: { version: 1 } }]);
    const handlers = new Map<string, (payload: unknown) => Promise<void>>();
    registerScopeFeedback({ subscribe: (type, fn) => handlers.set(type, fn) }, (_ws, fn) => fn(db));
    const consume = () => handlers.get('mn.scope.feedback')!({ version: 1, workspaceId: w });
    const binding = async (id: string) =>
      (
        await db.query(
          'SELECT reason,bound_by FROM mn_scope_members WHERE scope_id=$1 AND workspace_id=$2 AND meeting_id=$3',
          [id, w, incoming],
        )
      ).rows;
    expect(await binding(project)).toEqual([{ reason: 'suggestion-accepted', bound_by: actor }]);
    await db.query(
      "UPDATE workspaces SET settings=jsonb_set(settings,'{storylineAutomation,paused}','true') WHERE id=$1",
      [w],
    );
    await consume();
    expect((await binding(client)).length).toBe(1);
    await db.query(
      "UPDATE workspaces SET settings=jsonb_set(settings,'{storylineAutomation,paused}','false') WHERE id=$1",
      [w],
    );
    await consume();
    await consume();
    expect(await binding(client)).toEqual([]);
    expect(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM mn_scope_tag_events WHERE workspace_id=$1 AND meeting_id=$2 AND scope_id=$3 AND event='withdrawn'",
          [w, incoming, client],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(await binding(project)).toEqual([{ reason: 'suggestion-accepted', bound_by: actor }]);
    await db.query("UPDATE assets SET title='其他',content='无项目' WHERE workspace_id=$1 AND id=$2", [
      w,
      incoming,
    ]);
    await reconcileTags(db, w);
    expect(await binding(project)).toEqual([{ reason: 'suggestion-accepted', bound_by: actor }]);
    await db.query('ROLLBACK TO SAVEPOINT explicit_confirmation');
    expect(await events()).toEqual([]);
    expect(await binding(project)).toEqual([{ reason: 'adr008:classification:v1', bound_by: null }]);
    await db.query('UPDATE assets SET is_hidden=true WHERE id=$1', [incoming]);
    expect((await reconcileTags(db, w)).changes).toBe(3);
    const outside = randomUUID();
    await insert(outside, w);
    const before = await db.query('SELECT * FROM mn_scope_members ORDER BY meeting_id,scope_id');
    expect((await reconcileTags(db, w, project)).changes).toBe(0);
    expect((await db.query('SELECT * FROM mn_scope_members ORDER BY meeting_id,scope_id')).rows).toEqual(
      before.rows,
    );
    expect(
      (await db.query('SELECT * FROM mn_scope_tag_events WHERE meeting_id=$1', [outside])).rowCount,
    ).toBe(0);
    await db.query('UPDATE assets SET is_deleted=true WHERE id=$1', [outside]);
    await db.query(
      "DELETE FROM mn_scope_members WHERE meeting_id=$1 AND scope_id IN(SELECT id FROM mn_scopes WHERE name='青屿社')",
      [a],
    );
    expect((await reconcileTags(db, w)).added).toBe(0);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE assets SET is_deleted=true WHERE id=$1', [b]);
    await reconcileTags(db, w);
    expect((await db.query('SELECT * FROM mn_scope_members WHERE meeting_id=$1', [b])).rowCount).toBe(0);
    expect((await db.query('SELECT * FROM mn_scopes WHERE workspace_id=$1', [other])).rowCount).toBe(0);
    // 不同日期的独立历史标题支持接续，自动回标不能反过来为自己作证。
    await db.query(`CREATE OR REPLACE VIEW v_mn_meeting AS SELECT id,workspace_id,title,
      COALESCE((metadata->>'date')::timestamptz,now()) AS meeting_date FROM assets`);
    const delivery = randomUUID();
    await db.query(
      "INSERT INTO mn_scopes(id,workspace_id,kind,name,slug) VALUES($1,$2,'project','配送','delivery')",
      [delivery, w],
    );
    const samples = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const [i, id] of samples.entries()) {
      await db.query(
        `INSERT INTO assets(id,workspace_id,title,metadata) VALUES($1,$2,$3,jsonb_build_object('date',$4::text))`,
        [
          id,
          w,
          ['海岛配送方案会', '海岛配送验收', '20261203_海岛配送周会.md', '20261204_海岛配送复盘.md'][i],
          '2026-12-0' + (i + 1),
        ],
      );
      if (i < 2)
        await db.query(
          'INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id,bound_by) VALUES($1,$2,$3,$4)',
          [w, delivery, id, randomUUID()],
        );
    }
    const autoCount = async () =>
      (
        await db.query(
          "SELECT 1 FROM mn_scope_members WHERE workspace_id=$1 AND scope_id=$2 AND reason='adr008:classification:v1'",
          [w, delivery],
        )
      ).rowCount;
    await reconcileTags(db, w, project);
    expect(await autoCount()).toBe(0);
    // A second accepted example supplies the missing project history. No run or new analysis.
    await db.query('SAVEPOINT second_example');
    await db.query('DELETE FROM mn_scope_members WHERE workspace_id=$1 AND scope_id=$2 AND meeting_id=$3', [
      w,
      delivery,
      samples[1],
    ]);
    await consume();
    expect(await autoCount()).toBe(0);
    const nextChoice = randomUUID();
    await db.query(
      `INSERT INTO mn_scope_suggestions(id,workspace_id,meeting_id,scope_id,scope_kind,rank,score,source)
      VALUES ($1,$2,$3,$4,'project',1,1,'manual')`,
      [nextChoice, w, samples[1], delivery],
    );
    await acceptScopeSuggestion(db, new ScopeService({ db } as never), w, nextChoice, null);
    await enqueueScopeFeedback(db, w);
    expect((await events()).length).toBe(1);
    await consume();
    expect(await autoCount()).toBe(2);
    await consume();
    expect(await autoCount()).toBe(2);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [w, samples[1]]);
    await consume();
    expect(await autoCount()).toBe(0);
    await db.query('ROLLBACK TO SAVEPOINT second_example');
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(2);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [w, samples[0]]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
    await db.query('CREATE TABLE mn_agenda_items(workspace_id uuid,meeting_id uuid,title text)');
    const focus = randomUUID();
    await db.query(
      "INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'周例会','配送需要对账。配送成本下降。')",
      [focus, w],
    );
    await db.query("INSERT INTO mn_agenda_items VALUES($1,$2,'配送 定价'),($3,$2,'配送 结算')", [
      w,
      focus,
      other,
    ]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
    await db.query("INSERT INTO mn_agenda_items VALUES($1,$2,'配送 结算')", [w, focus]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(1);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query("UPDATE mn_agenda_items SET title='其他议题' WHERE workspace_id=$1 AND meeting_id=$2", [
      w,
      focus,
    ]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
    await db.query("UPDATE mn_scopes SET description='海岛运费、船舶调度' WHERE workspace_id=$1 AND id=$2", [
      w,
      delivery,
    ]);
    await db.query(
      "UPDATE assets SET title='船舶调度周会',content='本周船舶调度增加一班。' WHERE workspace_id=$1 AND id=$2",
      [w, focus],
    );
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(1);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE mn_scopes SET description=NULL WHERE workspace_id=$1 AND id=$2', [w, delivery]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
    // 两次人工归属支持后续会议。隐藏早期来源后，自动标记不能作为新样本反向维持自己。
    for (const [i, title] of ['港口扩建', '港口验收', '港口增班', '港口复盘'].entries()) {
      await db.query(
        'UPDATE assets SET is_hidden=false,title=$3,content=$4 WHERE workspace_id=$1 AND id=$2',
        [
          w,
          samples[i],
          title,
          [
            '港口开始配送。今日配送到达港口。',
            '港口配送已验收。明天调整港口配送。',
            '增加港口配送。下周配送到港口。',
            '港口配送已完成。港口安排新配送。',
          ][i],
        ],
      );
    }
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(2);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [w, samples[0]]);
    await reconcileTags(db, w);
    expect(await autoCount()).toBe(0);
    // Exercise the production snapshot reader and writer with a single fictional Stage action.
    await db.query(`
      CREATE TABLE mn_commitments(id uuid,workspace_id uuid,meeting_id uuid,text text,person_id uuid,
        evidence_refs jsonb,source text,anchor_turns int[],created_at timestamptz,updated_at timestamptz,
        node_status text,retracted_at timestamptz,confidentiality text,raw_name text,state text DEFAULT 'on_track');
      CREATE TABLE mn_decisions(LIKE mn_commitments,metadata jsonb,title text,rationale text,
        is_current boolean,superseded_by_id uuid,proposer_person_id uuid,proposer_raw_name text);
      CREATE TABLE mn_open_questions(LIKE mn_commitments,first_raised_meeting_id uuid,owner_person_id uuid,metadata jsonb);
      CREATE TABLE mn_judgments(LIKE mn_commitments,abstracted_from_meeting_id uuid,author_person_id uuid);
      CREATE TABLE mn_relations(id uuid,workspace_id uuid,meeting_id uuid,layer text,rel text,evidence jsonb,
        status text,src_type text,src_id uuid,dst_type text,dst_id uuid);
      CREATE TABLE mn_agenda_members(node_type text,node_id uuid,agenda_item_id uuid);
      ALTER TABLE mn_agenda_items ADD id uuid,ADD source text,ADD created_at timestamptz,ADD quote text,ADD anchor_turns int[]`);
    const meeting = randomUUID(),
      node = randomUUID();
    const action = '明天交付一号灯箱',
      proof = '星港项目的一号灯箱由青屿社验收';
    const content = action + '\n\n' + proof;
    const stage = buildStage0({ content });
    const sk = {
      decisions: [],
      commitments: [
        {
          localId: 'C1',
          quote: action,
          anchorTurns: [1],
          mandate: {
            turn: 2,
            quote: proof,
            deliverable: '一号灯箱',
            project: '星港项目',
            recipient: '青屿社',
          },
        },
      ],
    } as unknown as Parameters<typeof takeMandates>[1];
    const snapshot = snapshotMandates({ workspace: w, meeting }, stage, takeMandates(stage, sk), sk, {
      C1: { type: 'mn.commitment', id: node },
    });
    await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'例会',$3)", [
      meeting,
      w,
      content,
    ]);
    await db.query(
      `INSERT INTO mn_commitments VALUES($1,$2,$3,$4,NULL,$5,'staged',ARRAY[1],now(),now(),'active',NULL,'internal')`,
      [node, w, meeting, action, JSON.stringify([{ quote: action }])],
    );
    await db.query(`INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded',$4,now())`, [
      randomUUID(),
      w,
      meeting,
      JSON.stringify({ stageMandates: snapshot }),
    ]);
    const countTags = async () =>
      (await db.query('SELECT * FROM mn_scope_members WHERE workspace_id=$1 AND meeting_id=$2', [w, meeting]))
        .rowCount;
    await reconcileTags(db, w);
    // The original client witness was manually excluded and the other is
    // deleted. The lone mandate can corroborate the project only.
    expect((await db.query('SELECT scope_id FROM mn_scope_members WHERE workspace_id=$1 AND meeting_id=$2',
      [w,meeting])).rows).toEqual([{ scope_id: project }]);
    await db.query('UPDATE assets SET is_deleted=false WHERE workspace_id=$1 AND id=$2', [w,b]);
    await reconcileTags(db,w);
    expect(await countTags()).toBe(2);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE mn_commitments SET retracted_at=now() WHERE workspace_id=$1 AND id=$2', [w, node]);
    await reconcileTags(db, w);
    expect(await countTags()).toBe(0);
    // Stage-only cold start. No title, person, directory or manual assignment supplies the new names.
    const batch = [randomUUID(), randomUUID(), randomUUID()];
    const addDelivery = async (i: number) => {
      const meeting = batch[i],
        node = randomUUID(),
        deliverable = '三号展厅模型';
      const action = ['明天制作', '本周交付', '今天验收'][i] + deliverable;
      const proof = [
        '晨雀厂为松河社制作山海工程的三号展厅模型',
        '山海工程安排晨雀厂把三号展厅模型交给松河社',
        '松河社收到晨雀厂的三号展厅模型',
      ][i];
      const content = action + '\n\n' + proof;
      const stage = buildStage0({ content });
      const sk = {
        decisions: [],
        commitments: [
          {
            localId: 'C1',
            quote: action,
            anchorTurns: [1],
            mandate: {
              turn: 2,
              quote: proof,
              deliverable,
              provider: '晨雀厂',
              recipient: '松河社',
              project: i === 2 ? undefined : '山海工程',
            },
          },
        ],
      } as unknown as Parameters<typeof takeMandates>[1];
      const snapshot = snapshotMandates({ workspace: w, meeting }, stage, takeMandates(stage, sk), sk, {
        C1: { type: 'mn.commitment', id: node },
      });
      await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'例会',$3)", [
        meeting,
        w,
        content,
      ]);
      await db.query(
        `INSERT INTO mn_commitments VALUES($1,$2,$3,$4,NULL,$5,'staged',ARRAY[1],now(),now(),'active',NULL,'internal')`,
        [node, w, meeting, action, JSON.stringify([{ quote: action }])],
      );
      await db.query(`INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded',$4,now())`, [
        randomUUID(),
        w,
        meeting,
        JSON.stringify({ stageMandates: snapshot }),
      ]);
    };
    const derived = async () =>
      (
        await db.query(
          `SELECT m.meeting_id,s.id,s.kind
      FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1
      WHERE m.workspace_id=$1 AND s.metadata->>'origin'='adr008-delivery' AND m.meeting_id=ANY($2::uuid[])`,
          [w, batch],
        )
      ).rows;
    await addDelivery(0);
    await reconcileTags(db, w);
    expect((await derived()).length).toBe(0);
    await addDelivery(1);
    await reconcileTags(db, w, project);
    expect((await derived()).length).toBe(0);
    await reconcileTags(db, w);
    expect((await derived()).length).toBe(6);
    await addDelivery(2);
    await reconcileTags(db, w);
    const delivered = await derived();
    expect(delivered.length).toBe(9);
    expect(new Set(delivered.map((r) => r.id)).size).toBe(3);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    // A limited pilot cannot withdraw groups whose full-workspace evidence it cannot inspect.
    await reconcileTags(db, w, delivered.find((r) => r.kind === 'project')!.id);
    expect((await derived()).length).toBe(9);
    // A manually locked assignment survives loss of corroboration. A previous automatic one cannot testify.
    await db.query(
      `UPDATE mn_scope_members SET bound_by=$1 WHERE workspace_id=$2 AND meeting_id=$3 AND scope_id=$4`,
      [randomUUID(), w, batch[2], delivered.find((r) => r.kind === 'project')!.id],
    );
    await db.query('UPDATE mn_commitments SET retracted_at=now() WHERE workspace_id=$1 AND meeting_id=$2', [
      w,
      batch[0],
    ]);
    await reconcileTags(db, w);
    expect((await derived()).filter((r) => r.kind === 'project').map((r) => r.meeting_id)).toEqual([
      batch[2],
    ]);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [w, batch[1]]);
    await reconcileTags(db, w);
    expect((await derived()).length).toBe(1);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    // One commissioning organization, three work products, two explicitly
    // named project proofs. Round-trip the v2 offsets through PostgreSQL jsonb.
    const work = [randomUUID(), randomUUID(), randomUUID()];
    for (const [i, meeting] of work.entries()) {
      const deliverable = ['四号水位图板', '东厅灯光模型', '潮汐定时装置'][i];
      const node = randomUUID();
      const action = '本周制作' + deliverable;
      const quote = (i === 2 ? '本批' : '潮生工程') + '确定交付' + deliverable;
      const context = {
        commissioner: { turn: 3, quote: '青鸟社委托制作' + deliverable, value: '青鸟社' },
        objective: { turn: 4, quote: deliverable + '用于复原南馆潮汐过程', value: '复原南馆潮汐过程' },
        acceptance: { turn: 5, quote: deliverable + '要求误差小于三秒', value: '误差小于三秒' },
      };
      const content = [action, quote, ...Object.values(context).map((c) => c.quote)].join('\n\n');
      const stage = buildStage0({ content });
      const sk = {
        decisions: [],
        commitments: [
          {
            localId: 'C1',
            quote: action,
            anchorTurns: [1],
            mandate: {
              deliverable,
              quote: i === 0 ? '确定交付' + deliverable : quote,
              turn: 2,
              project: i === 1 ? '潮生工程' : undefined,
              context,
            },
          },
        ],
      } as unknown as Parameters<typeof takeMandates>[1];
      const snapshot = snapshotMandates({ workspace: w, meeting }, stage, takeMandates(stage, sk), sk, {
        C1: { type: 'mn.commitment', id: node },
      });
      expect(snapshot.version).toBe(2);
      await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'例会',$3)", [
        meeting,
        w,
        content,
      ]);
      await db.query(
        "INSERT INTO mn_commitments VALUES($1,$2,$3,$4,NULL,$5,'staged',ARRAY[1],now(),now(),'active',NULL,'internal')",
        [node, w, meeting, action, JSON.stringify([{ quote: action }])],
      );
      const runId = randomUUID();
      let staged;
      if (i === 0) {
        // Only the Stage 3 quote names the project at this occurrence.
        const fact = { subject: '潮生工程', predicate: '确定交付', object: deliverable, quote,
          anchorTurns: [2], confidence: 1 };
        const factWork = snapshotFactWork({ workspace: w, meeting, runId }, stage, [{
          ...fact, subject: { name: fact.subject, refId: null },
          work: { project: fact.subject, cue: fact.predicate, deliverable },
        }]);
        expect(factWork.length).toBe(1);
        const written = await ingestFacts(db, w, [{ ...fact, id: randomUUID() }], {
          assetId: meeting, sourceTag: 'staged', replaceSourceTags: [], baseContext: { runId, meetingId: meeting },
        });
        expect(written.inserted).toBe(1);
        staged = { stage3: { promptVersion: 'stage3@v9', factWork } };
      }
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded',$4,now())", [
        runId,
        w,
        meeting,
        JSON.stringify({ stageMandates: snapshot, staged }),
      ]);
      await reconcileTags(db, w);
    }
    const workTags = async () =>
      (
        await db.query(
          `SELECT s.name FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1
      WHERE m.workspace_id=$1 AND m.meeting_id=$2 ORDER BY s.kind`,
          [w, work[2]],
        )
      ).rows
        .map((r) => r.name)
        .sort();
    expect(await workTags()).toEqual(['潮生工程', '青鸟社'].sort());
    expect((await reconcileTags(db, w)).changes).toBe(0);
    for (const current of [false, true]) {
      await db.query('UPDATE content_facts SET is_current=$2 WHERE asset_id=$1', [work[0], current]);
      await reconcileTags(db, w);
      expect(await workTags()).toEqual(current ? ['潮生工程', '青鸟社'].sort() : ['青鸟社']);
    }
    await db.query(
      "UPDATE assets SET content=replace(content,'误差小于三秒','误差小于五秒') WHERE workspace_id=$1 AND id=$2",
      [w, work[0]],
    );
    await reconcileTags(db, w);
    expect(await workTags()).toEqual(['青鸟社']);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [w, work[1]]);
    await reconcileTags(db, w);
    expect(await workTags()).toEqual([]);

    // No project directory or name. Re-read the original mandate offsets on every pass.
    const anonymous = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const assigned = async () => (await db.query(
      `SELECT s.id,s.name,s.metadata,count(*)::int AS members FROM mn_scope_members m
       JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1 AND s.kind='project'
       WHERE m.workspace_id=$1 AND m.meeting_id=ANY($2::uuid[]) GROUP BY s.id`, [w, anonymous],
    )).rows;
    const addCommission = async (i: number) => {
      const meeting = anonymous[i], node = randomUUID();
      const deliverable = ['天台风向盘', '转速记录仪', '风速计量表', '指针校正器', '天台风向盘'][i];
      const project = i < 2 ? undefined : i === 4 ? '塔顶观测工程' : '风行工程';
      const action = (i === 4 ? '复核安装后的' : '下周调试') + deliverable;
      const quote = (project ?? '本批') + '确定交付' + deliverable;
      const context = {
        commissioner: { turn: 3, quote: '晨风社委托制作' + deliverable, value: '晨风社' },
        objective: { turn: 4, quote: deliverable + '用于重现高塔风向变化', value: '重现高塔风向变化' },
        acceptance: { turn: 5, quote: deliverable + '要求偏差小于两度', value: '偏差小于两度' },
      };
      const content = [action, quote, ...Object.values(context).map((c) => c.quote)].join('\n\n');
      const stage = buildStage0({ content });
      const sk = {
        decisions: [],
        commitments: [{ localId: 'C1', text: action, quote: action, anchorTurns: [1],
          mandate: { deliverable, quote, turn: 2, project, context } }],
      } as unknown as Parameters<typeof takeMandates>[1];
      const snapshot = snapshotMandates({ workspace: w, meeting }, stage, takeMandates(stage, sk), sk, {
        C1: { type: 'mn.commitment', id: node },
      });
      expect(snapshot.version).toBe(2);
      await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'例会',$3)", [
        meeting, w, content,
      ]);
      await db.query(
        "INSERT INTO mn_commitments VALUES($1,$2,$3,$4,NULL,$5,'staged',ARRAY[1],now(),now(),'active',NULL,'internal')",
        [node, w, meeting, action, JSON.stringify([{ quote: action }])],
      );
      const runId = randomUUID();
      const stageActionVersions = snapshotActions({ workspace: w, meeting, runId },
        sk as unknown as Parameters<typeof snapshotActions>[1], { C1: { type: 'mn.commitment', id: node } });
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded',$4,now())", [
        runId, w, meeting, JSON.stringify({ stageMandates: snapshot, stageActionVersions }),
      ]);
      await reconcileTags(db, w);
    };
    await addCommission(0);
    expect(await assigned()).toEqual([]);
    await addCommission(1);
    const opened = await assigned();
    expect(opened.length).toBe(1);
    expect(opened[0].name).toBe('重现高塔风向变化');
    expect(opened[0].members).toBe(2);
    expect(Object.keys(opened[0].metadata).sort()).toEqual(['commissionKey', 'origin']);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    for (const hidden of [true, false]) {
      await db.query('UPDATE assets SET is_hidden=$3 WHERE workspace_id=$1 AND id=$2', [w, anonymous[0], hidden]);
      await reconcileTags(db, w);
      expect(await assigned()).toEqual(hidden ? [] : opened);
    }
    for (const state of ['done', 'cancelled', 'on_track']) {
      await db.query("UPDATE mn_commitments SET state=$3,updated_at=now()+interval '1 day' WHERE workspace_id=$1 AND meeting_id=$2",
        [w, anonymous[0], state]);
      await reconcileTags(db, w);
      expect(await assigned()).toEqual(state === 'cancelled' ? [] : opened);
    }
    for (const person of [randomUUID(), null]) {
      await db.query("UPDATE mn_commitments SET person_id=$3 WHERE workspace_id=$1 AND meeting_id=$2",
        [w, anonymous[0], person]);
      await reconcileTags(db, w);
      expect(await assigned()).toEqual(person ? [] : opened);
    }
    const official = randomUUID();
    await db.query("INSERT INTO mn_scopes(id,kind,workspace_id,name) VALUES($1,'project',$2,'塔顶观测工程')", [official,w]);
    await addCommission(4);
    const linked = await assigned();
    expect(linked.length).toBe(1);
    expect(linked[0].id).toBe(official);
    expect(linked[0].members).toBe(3);
    expect((await reconcileTags(db,w)).changes).toBe(0);
    for (const hide of [true, false, true]) {
      await db.query('UPDATE assets SET is_hidden=$3 WHERE workspace_id=$1 AND id=$2',[w,anonymous[4],hide]);
      await reconcileTags(db,w);
      expect(await assigned()).toEqual(hide ? opened : linked);
    }
    await addCommission(2);
    expect(await assigned()).toEqual([]);
    await addCommission(3);
    const formal = await assigned();
    expect(formal.length).toBe(1);
    expect(formal[0].members).toBe(4);
    expect(formal[0].name).toBe('风行工程');
    expect((await reconcileTags(db, w)).changes).toBe(0);

    // Stage 3 alone can corroborate a role. Losing either fact invalidates the pair.
    const meetings = [randomUUID(), randomUUID()];
    const countRoles = async () => (await db.query(
      `SELECT m.meeting_id FROM mn_scope_members m JOIN mn_scopes s
       ON s.id=m.scope_id AND s.workspace_id=$1 AND s.kind='client' AND s.name='辰光工坊'
       WHERE m.workspace_id=$1 AND m.meeting_id=ANY($2::uuid[])`, [w, meetings],
    )).rowCount;
    for (const [i, meeting] of meetings.entries()) {
      const runId = randomUUID();
      const quote = '辰光工坊已交付灯光图纸第' + (i + 1) + '版。';
      const fact = { subject: '辰光工坊', predicate: '完成交付', object: '展厅布光图', quote,
        anchorTurns: [1], confidence: 1 };
      const factWork = snapshotFactWork({ workspace: w, meeting, runId }, buildStage0({ content: quote }), [{
        ...fact, subject: { name: fact.subject, refId: null },
        work: i === 0
          ? { role: 'provider', cue: '已交付', deliverable: '灯光图纸' }
          : { provider: '辰光工坊', cue: '已交付', deliverable: '灯光图纸' },
      }]);
      expect(factWork.length).toBe(1);
      await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'工作周会',$3)",
        [meeting, w, quote]);
      const written = await ingestFacts(db, w, [{ ...fact, id: randomUUID() }], {
        assetId: meeting, sourceTag: 'staged', replaceSourceTags: [], baseContext: { runId, meetingId: meeting },
      });
      expect(written.inserted).toBe(1);
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded',$4,now())",
        [runId, w, meeting, JSON.stringify({ staged: { stage3: { promptVersion: i === 0 ? 'stage3@v8' : 'stage3@v9', factWork } } })]);
      await reconcileTags(db, w);
      expect(await countRoles()).toBe(i === 0 ? 0 : 2);
    }
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE content_facts SET is_current=false WHERE asset_id=$1', [meetings[0]]);
    await reconcileTags(db, w);
    expect(await countRoles()).toBe(0);
    // Same evidence lifecycle, distinct roles. v10 had no explicit institution kind.
    const activityPair = async (kind:'project'|'client', subject:string, subjectEntityId:string, matters:[string,string], target=false) => {
      const pair = [randomUUID(),randomUUID()];
      const linked = async () => (await db.query(
        `SELECT m.meeting_id FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1
         WHERE m.workspace_id=$1 AND s.name=$3 AND s.kind=$4 AND m.meeting_id=ANY($2::uuid[])`,
        [w,pair,subject,kind],
      )).rowCount;
      for (const [i,meeting] of pair.entries()) {
        const runId = randomUUID(), matter = matters[i];
        const directed = target && i === 1;
        const quote = directed ? '明远剧场批准了'+subject+'的'+matter+'。' : subject+'确认了'+matter+'。';
        const mixed = kind === 'project' && i === 1;
        const promptVersion = directed ? 'stage3@v14' : mixed ? 'stage3@v13' : kind === 'project' ? 'stage3@v12' : 'stage3@v10';
        const content = mixed ? [
          'Get达人', '📑 智能总结', '尚未整理。', '原文',
          '🟢 说话人1 [00:00:01] 如果有时间再讨论。\n🟣 说话人2 [00:00:02] ' + quote,
        ].join('\n\n') : quote;
        const fact = {
          ...(directed ? {subject:'明远剧场', objectEntityId:subjectEntityId, predicate:'批准', object:subject}
            : {subject,subjectEntityId,predicate:'确认',object:matter}),
          quote, anchorTurns:[mixed ? 5 : 1],confidence:1,
        };
        const stage = buildStage0({content,entities:directed?[{id:subjectEntityId,name:subject,type:kind}]:[]});
        const factWork = snapshotFactWork({workspace:w,meeting,runId,promptVersion}, stage, [{
          ...fact,subject:{name:fact.subject,refId:null},
          object: directed ? {name:subject,refId:'E:01'} : matter,
          activity:{...(kind==='project'?{kind}:{}),...(directed?{targetProject:subject}:{}),cue:fact.predicate,matter},
        }]);
        expect(factWork.length).toBe(1);
        await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'例会',$3)",[meeting,w,content]);
        const factId = randomUUID();
        const write = () => ingestFacts(db,w,[{...fact,id:factId}],{
          assetId:meeting,sourceTag:'staged',replaceSourceTags:[],baseContext:{runId,meetingId:meeting},
        });
        const saved = await write();
        expect(saved.inserted).toBe(1);
        if (mixed) {
          const repeated = await write();
          expect(repeated.inserted).toBe(0);
          expect(repeated.skipped).toBe(1);
        }
        await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded',$4,now())",
          [runId,w,meeting,JSON.stringify({staged:{stage3:{promptVersion,factWork}}})]);
        await reconcileTags(db,w);
        expect(await linked()).toBe(i===0?0:2);
      }
      expect((await reconcileTags(db,w)).changes).toBe(0);
      return {pair,linked};
    };
    const projectEntity = randomUUID();
    await db.query("INSERT INTO content_entities VALUES($1,'project','飞羽计划','{}')",[projectEntity]);
    const milestones = await activityPair('project','飞羽计划',projectEntity,['一期预算','二期方案']);
    await db.query('UPDATE content_facts SET is_current=false WHERE asset_id=$1',[milestones.pair[0]]);
    await reconcileTags(db,w);
    expect(await milestones.linked()).toBe(0);

    const approvalProject = randomUUID();
    await db.query("INSERT INTO content_entities VALUES($1,'project','潮汐计划','{}')",[approvalProject]);
    const directed = await activityPair('project','潮汐计划',approvalProject,['一期立项','二期预算'],true);
    await db.query("UPDATE content_entities SET entity_type='company' WHERE id=$1",[approvalProject]);
    await reconcileTags(db,w);
    expect(await directed.linked()).toBe(0);
    await db.query("UPDATE content_entities SET entity_type='project' WHERE id=$1",[approvalProject]);
    await reconcileTags(db,w);
    expect(await directed.linked()).toBe(2);
    await db.query("UPDATE content_facts SET context=context-'objectEntityId' WHERE asset_id=$1",[directed.pair[1]]);
    await reconcileTags(db,w);
    expect(await directed.linked()).toBe(0);

    const troupe = randomUUID(), namesake = randomUUID();
    await db.query("INSERT INTO content_entities VALUES($1,'organization','青禾剧社','{}'),($2,'company','青禾剧社','{}')",
      [troupe,namesake]);
    const {pair:participants,linked:linkedParticipants} = await activityPair('client','青禾剧社',troupe,['巡演档期','乐队预算']);
    const troupeGroup = (await db.query(
      "SELECT id,metadata->>'ownerEntity' AS owner FROM mn_scopes WHERE workspace_id=$1 AND name='青禾剧社'", [w],
    )).rows;
    expect(troupeGroup).toEqual([{id:troupeGroup[0].id,owner:troupe}]);
    for (const entity of [namesake, troupe]) {
      await db.query(`UPDATE content_facts SET context=jsonb_set(context,'{subjectEntityId}',to_jsonb($2::text))
        WHERE asset_id=$1 AND EXISTS (SELECT 1 FROM assets WHERE id=$1 AND workspace_id=$3)`,
        [participants[1],entity,w]);
      await reconcileTags(db,w);
      expect(await linkedParticipants()).toBe(entity === troupe ? 2 : 0);
    }
    await db.query('SAVEPOINT rename_party');
    const directory = randomUUID(), groupId = troupeGroup[0].id;
    await db.query("UPDATE mn_scopes SET name='青禾艺术剧社' WHERE workspace_id=$1 AND id=$2", [w,groupId]);
    await db.query(`INSERT INTO kernel_registry_entries(id,workspace_id,name,state,kind,role,external_key)
      VALUES($1,$2,'青禾艺术剧社','confirmed','scope','client',$3)`,[directory,w,'mn_scope:'+groupId]);
    const byGroup = async () => (await db.query(
      'SELECT meeting_id FROM mn_scope_members WHERE workspace_id=$1 AND scope_id=$2',[w,groupId])).rowCount;
    await reconcileTags(db,w);
    expect(await byGroup()).toBe(0);
    await db.query("INSERT INTO kernel_registry_aliases VALUES($1,$2,'青禾剧社')", [directory,w]);
    await reconcileTags(db,w);
    expect(await byGroup()).toBe(2);
    expect((await reconcileTags(db,w)).changes).toBe(0);
    expect((await db.query("SELECT id FROM mn_scopes WHERE workspace_id=$1 AND name='青禾剧社'",[w])).rowCount).toBe(0);
    await db.query('ROLLBACK TO SAVEPOINT rename_party');
    for (const hidden of [true,false]) {
      await db.query('UPDATE assets SET is_hidden=$3 WHERE workspace_id=$1 AND id=$2',[w,participants[0],hidden]);
      await reconcileTags(db,w);
      expect(await linkedParticipants()).toBe(hidden?0:2);
    }
    await db.query("UPDATE assets SET content=content||' 后续取消。' WHERE workspace_id=$1 AND id=$2",[w,participants[0]]);
    await reconcileTags(db,w);
    expect(await linkedParticipants()).toBe(0);
    // A typed institution can own the action without a Stage 3 delivery snapshot.
    // Both original actions must remain valid for an automatically created group.

    const agency = '山鹭工坊', entity = randomUUID(), jobs = [randomUUID(), randomUUID()];
    await db.query("INSERT INTO content_entities VALUES($1,'organization',$2,'{}')", [entity,agency]);
    const agencyLinks = async () => (await db.query(
      `SELECT m.meeting_id FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1
       WHERE m.workspace_id=$1 AND s.name=$2 AND s.kind='client' AND s.metadata->>'ownerEntity'=$3`,
      [w,agency,entity],
    )).rowCount;
    for (const [i, meeting] of jobs.entries()) {
      const runId = randomUUID(), task = agency+'负责制作'+['展板','灯箱'][i], quote=task+'，周五交付。';
      const metadata = { analysis: { _generated: { by: 'staged', runId }, summary: {
        actionItems: [{ who: agency, what: task }],
      } } };
      await db.query("INSERT INTO assets(id,workspace_id,title,content,metadata) VALUES($1,$2,'周会',$3,$4)",
        [meeting,w,quote,JSON.stringify(metadata)]);
      await db.query(`INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,raw_name,source,anchor_turns,
        evidence_refs,created_at,updated_at,node_status,confidentiality,state)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,'staged','{1}',$5,now(),now(),'active','internal','on_track')`,
        [w,meeting,task,agency,JSON.stringify([{turn:1,quote}])]);
      await db.query(`INSERT INTO content_facts(id,asset_id,subject,predicate,object,context,is_current)
        VALUES(gen_random_uuid(),$1,$2,'负责制作','展陈物',$3,true)`,[meeting,agency,JSON.stringify({
          meetingId:meeting,source:'staged',runId,subjectEntityId:entity,anchorTurns:[1],quote,
        })]);
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded',$4,now())",
        [runId,w,meeting,JSON.stringify({ staged:{stage3:{groups:4,failedGroups:0},stage5:{analysis:'written'}} })]);
      if (!i) {
        const ctx = { workspace: w, meeting, runId, promptVersion: 'stage3@v14' };
        const factSpans = captureFactSpans(ctx, quote, [{ object: '展板', anchorTurns: [1], quote }]);
        const batch = { promptVersion: ctx.promptVersion, factSpans, persisted: { items: { facts: 1 } } };
        await db.query(`UPDATE mn_runs SET metadata=jsonb_set(metadata,'{staged,stage3}',
          (metadata#>'{staged,stage3}') || $3::jsonb) WHERE workspace_id=$1 AND id=$2`,
          [w, runId, JSON.stringify(batch)]);
        const saved = (await readCaptured(db,w,[meeting],true))[0];
        const key = { ...saved, runId: saved.runId!, promptVersion: saved.promptVersion! };
        expect(restoreFactSpans(key, quote, Number(saved.persistedFacts), saved.factSpans))
          .toEqual([{turn:1,terms:['展板']}]);
        expect('factSpans' in (await readCaptured(db,w,[meeting]))[0]).toBe(false);
        expect(await readCaptured(db,randomUUID(),[meeting],true)).toEqual([]);
      }
      await reconcileTags(db,w);
      expect(await agencyLinks()).toBe(i===0?0:2);
    }
    expect((await reconcileTags(db,w)).changes).toBe(0);
    {
      await db.query('SAVEPOINT merged_stage');
      for (const [okBranches, failedGroups, count] of [
        [['people', 'meta', 'knowledge', 'tension'], 0, 2],
        [['knowledge', 'tension'], 0, 0],
        [['people', 'meta', 'knowledge', 'tension'], 1, 0],
      ] as const) {
        await db.query(
          `UPDATE mn_runs SET metadata=jsonb_set(metadata,'{staged,stage3}',$3::jsonb)
              WHERE workspace_id=$1 AND scope_id=$2`,
          [w, jobs[0], JSON.stringify({ groups: 2, failedGroups, okBranches })],
        );
        await reconcileTags(db, w);
        expect(await agencyLinks()).toBe(count);
      }
      await db.query('ROLLBACK TO SAVEPOINT merged_stage');
      // Agency owns a commitment outside the summary. A full list alone
      // cannot prove which actions were omitted by the renderer.
      await db.query('SAVEPOINT unpublished_action');
      const extra = (
        await db.query(
          `SELECT c.id,c.text,c.evidence_refs->0->>'quote' AS quote,r.id AS run
             FROM mn_commitments c JOIN mn_runs r ON r.workspace_id=$1 AND r.scope_id=c.meeting_id
             WHERE c.workspace_id=$1 AND c.meeting_id=$2`,
          [w, jobs[0]],
        )
      ).rows[0];
      const items = Array.from({ length: 12 }, (_, i) => ({
        id: 'A' + (i + 1),
        who: '甲',
        what: '独立事项' + i,
        due: null,
      }));
      const context = { workspace: w, meeting: jobs[0], runId: extra.run };
      const omitted = {
        localId: 'C13',
        text: extra.text,
        owner: { name: agency, personId: null },
        quote: extra.quote,
        anchorTurns: [1],
      };
      const overflowSkeleton = {
        decisions: [],
        commitments: [...items.map((x, i) => ({ ...omitted, localId: 'C' + (i + 1), text: x.what })), omitted],
      } as unknown as Parameters<typeof snapshotActions>[1];
      const nodeIds = { C13: { id: extra.id, type: 'mn.commitment' } };
      const hashes = snapshotActions(context, overflowSkeleton, nodeIds);
      const overflow = captureOverflow(context, overflowSkeleton.commitments, nodeIds, items);
      const setList = async (list: unknown[]) =>
        db.query(
          "UPDATE assets SET metadata=jsonb_set(metadata,'{analysis,summary,actionItems}',$3::jsonb) WHERE workspace_id=$1 AND id=$2",
          [w, jobs[0], JSON.stringify(list)],
        );
      await setList(items);
      await reconcileTags(db, w);
      expect(await agencyLinks()).toBe(0);
      await db.query(
        `UPDATE mn_runs SET metadata=jsonb_set(metadata,'{staged,stage5,overflow}',$3::jsonb)
            ||jsonb_build_object('stageActionVersions',$4::jsonb) WHERE workspace_id=$1 AND id=$2`,
        [w, extra.run, JSON.stringify(overflow), JSON.stringify(hashes)],
      );
      await reconcileTags(db, w);
      expect(await agencyLinks()).toBe(2);
      expect((await reconcileTags(db, w)).changes).toBe(0);
      await setList(items.slice(1));
      await reconcileTags(db, w);
      expect(await agencyLinks()).toBe(0);
      await setList(items);
      await db.query("UPDATE mn_commitments SET text=text||'改期' WHERE workspace_id=$1 AND meeting_id=$2", [
        w,
        jobs[0],
      ]);
      await reconcileTags(db, w);
      expect(await agencyLinks()).toBe(0);
      await db.query('ROLLBACK TO SAVEPOINT unpublished_action');

      await db.query('SAVEPOINT separate_owner');
      const simple = '制作展板',
        proof = agency + '负责' + simple + '。';
      await db.query(
        "UPDATE assets SET content=$3,metadata=jsonb_set(metadata,'{analysis,summary,actionItems}',$4::jsonb) WHERE workspace_id=$1 AND id=$2",
        [w, jobs[0], proof, JSON.stringify([{ who: agency, what: simple }])],
      );
      await db.query(
        `UPDATE mn_commitments SET text=$3,evidence_refs=$4::jsonb WHERE workspace_id=$1 AND meeting_id=$2`,
        [w, jobs[0], simple, JSON.stringify([{ turn: 1, quote: proof }])],
      );
      await db.query(
        `UPDATE content_facts SET predicate='负责',object='展板',context=jsonb_set(context,'{quote}',to_jsonb($3::text))
            WHERE asset_id=$2 AND EXISTS(SELECT 1 FROM assets a WHERE a.id=$2 AND a.workspace_id=$1)`,
        [w, jobs[0], proof],
      );
      await reconcileTags(db, w);
      expect(await agencyLinks()).toBe(2);
      await db.query('UPDATE mn_commitments SET person_id=$3 WHERE workspace_id=$1 AND meeting_id=$2', [
        w,
        jobs[0],
        randomUUID(),
      ]);
      await reconcileTags(db, w);
      expect(await agencyLinks()).toBe(0);
      await db.query('ROLLBACK TO SAVEPOINT separate_owner');
    }

    await db.query("UPDATE mn_commitments SET state='cancelled' WHERE workspace_id=$1 AND meeting_id=$2",[w,jobs[0]]);
    await reconcileTags(db,w);
    expect(await agencyLinks()).toBe(0);
    await db.query("UPDATE mn_commitments SET state='on_track' WHERE workspace_id=$1 AND meeting_id=$2",[w,jobs[0]]);
    await reconcileTags(db,w);
    expect(await agencyLinks()).toBe(2);
    await db.query("UPDATE assets SET metadata=jsonb_set(metadata,'{analysis,summary,actionItems}','[]'::jsonb) WHERE workspace_id=$1 AND id=$2",[w,jobs[0]]);
    await reconcileTags(db,w);
    expect(await agencyLinks()).toBe(0);
    expect((await reconcileTags(db,w)).changes).toBe(0);
    // Independent business meetings with a named institution and no assigned commitment.
    const series = [randomUUID(), randomUUID()],
      org = randomUUID(),
      label = '竹岭工坊';
    await db.query("INSERT INTO content_entities VALUES($1,'company',$2,'{}')", [org, label]);
    const checkSeries = async () =>
      (
        await db.query(
          `SELECT m.meeting_id FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1
       WHERE m.workspace_id=$1 AND s.name=$2 AND s.kind='client' AND s.metadata->>'ownerEntity'=$3`,
          [w, label, org],
        )
      ).rowCount;
    for (const [i, meeting] of series.entries()) {
      const runId = randomUUID(),
        task = ['展板设计', '会场制作'][i];
      const quote = (i ? '我们' : label) + '今天确认' + task + '。';
      const text =
        quote +
        '\n\n' +
        '独立材料'.repeat(4500) +
        '。\n\n' +
        label +
        '需要复核尺寸。\n\n' +
        label +
        '负责' +
        task +
        '。';
      await db.query(
        "INSERT INTO assets(id,workspace_id,title,content,metadata) VALUES($1,$2,'调整后标题',$3,$4)",
        [meeting, w, text, JSON.stringify({ originalTitle: label + '讨论' + task })],
      );
      await db.query(
        `INSERT INTO content_facts(id,asset_id,subject,predicate,object,context,is_current)
        VALUES(gen_random_uuid(),$1,$2,'确认',$3,$4,true)`,
        [
          meeting,
          label,
          task,
          JSON.stringify({
            meetingId: meeting,
            source: 'staged',
            runId,
            subjectEntityId: org,
            anchorTurns: [1],
            quote,
          }),
        ],
      );
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded',$4,now())", [
        runId,
        w,
        meeting,
        JSON.stringify({ staged: { stage3: { groups: 4, failedGroups: 0 } } }),
      ]);
      await reconcileTags(db, w);
      expect(await checkSeries()).toBe(i === 0 ? 0 : 2);
    }
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE content_facts SET is_current=false WHERE asset_id=$1', [series[0]]);
    await reconcileTags(db, w);
    expect(await checkSeries()).toBe(0);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    // A second meeting can supply focus without an entity extraction of its own.
    await db.query("INSERT INTO mn_people VALUES ($1,$2,'{}','{}')", [w,label+'赵经理']);
    await db.query('UPDATE content_facts SET is_current=true WHERE asset_id=$1', [series[0]]);
    await db.query('UPDATE content_facts SET is_current=false WHERE asset_id=$1', [series[1]]);
    await reconcileTags(db, w);
    expect(await checkSeries()).toBe(2);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query("UPDATE assets SET metadata=metadata-'originalTitle' WHERE id=$1", [series[1]]);
    await reconcileTags(db, w);
    expect(await checkSeries()).toBe(0);
    // A new, titleless business series relies only on the two original
    // actions and the distinct current facts, never the old auto group.
    const workGroup = randomUUID();
    const agencyName = '云帆工坊';
    await db.query("INSERT INTO content_entities VALUES($1,'company',$2,'{}')", [workGroup, agencyName]);
    const activityMeetings = [randomUUID(), randomUUID()];
    const activeLinks = async () =>
      (
        await db.query(
          `SELECT m.meeting_id FROM mn_scope_members m JOIN mn_scopes s ON s.workspace_id=$1 AND s.id=m.scope_id
         WHERE m.workspace_id=$1 AND s.name=$2 AND s.metadata->>'ownerEntity'=$3 AND s.kind='client'`,
          [w, agencyName, workGroup],
        )
      ).rowCount;
    for (const [i, meeting] of activityMeetings.entries()) {
      const runId = randomUUID();
      const quote = agencyName + '今天确认' + (i ? '摄影器材' : '展架交付') + '。';
      const other = agencyName + '需要复核实测尺寸。';
      await db.query(
        "INSERT INTO assets(id,workspace_id,title,content,metadata) VALUES($1,$2,'例会',$3,'{}')",
        [meeting, w, [quote, other].join('\n\n')],
      );
      for (const [j, said] of [quote, other].entries())
        await db.query(
          `INSERT INTO content_facts(id,asset_id,subject,predicate,object,context,is_current)
            VALUES(gen_random_uuid(),$1,$2,'确认',$3,$4,true)`,
          [
            meeting,
            agencyName,
            said,
            JSON.stringify({
              meetingId: meeting,
              source: 'staged',
              runId,
              subjectEntityId: workGroup,
              anchorTurns: [j + 1],
              quote: said,
            }),
          ],
        );
      if (i)
        await db.query(
          `INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,source,anchor_turns,
         created_at,updated_at,node_status,confidentiality,evidence_refs,state) VALUES(gen_random_uuid(),
         $1,$2,$3,'staged',ARRAY[1],now(),now(),'active','internal',$4,'on_track')`,
          [w, meeting, quote, JSON.stringify([{ quote }])],
        );
      else
        await db.query(
          `INSERT INTO mn_decisions(id,workspace_id,meeting_id,title,source,anchor_turns,
         created_at,updated_at,node_status,confidentiality,metadata,is_current) VALUES(gen_random_uuid(),
         $1,$2,$3,'staged',ARRAY[1],now(),now(),'active','internal',$4,true)`,
          [w, meeting, quote, JSON.stringify({ quote })],
        );
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded','{}',now())", [
        runId,
        w,
        meeting,
      ]);
      await reconcileTags(db, w);
      expect(await activeLinks()).toBe(i ? 2 : 0);
    }
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query("UPDATE mn_commitments SET state='cancelled' WHERE workspace_id=$1 AND meeting_id=$2", [
      w,
      activityMeetings[1],
    ]);
    await reconcileTags(db, w);
    expect(await activeLinks()).toBe(0);
    // A delayed failure event consults the authoritative run and never augments a manual selection.
    await db.query('ALTER TABLE mn_runs ADD started_at timestamptz');
    const retry = randomUUID(),
      run = randomUUID();
    await insert(retry, w);
    await db.query("UPDATE assets SET created_at=now()+interval '1 second' WHERE id=$1", [retry]);
    await db.query(
      `INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','failed','{}',
      now()+interval '3 seconds',now()+interval '2 seconds')`,
      [run, w, retry],
    );
    const count = async () =>
      (await db.query('SELECT * FROM mn_scope_members WHERE workspace_id=$1 AND meeting_id=$2', [w, retry]))
        .rowCount;
    let dispatch!: (payload: { runId: string }) => Promise<void>;
    registerFailedIntake(
      {
        subscribe: (_event, fn) => {
          dispatch = fn;
        },
      },
      db,
      (err) => {
        throw err;
      },
      (ws, ids) => classifyIntake(ws, ids, (_ws, fn) => fn(db)),
    );
    await dispatch({ runId: run });
    expect(await count()).toBe(3);
    await dispatch({ runId: run });
    expect(await count()).toBe(3);
    const chosen = randomUUID();
    await insert(chosen, w);
    await db.query("UPDATE assets SET created_at=now()+interval '1 second' WHERE id=$1", [chosen]);
    await db.query('INSERT INTO mn_scope_members(workspace_id,meeting_id,scope_id) VALUES($1,$2,$3)', [
      w,
      chosen,
      project,
    ]);
    await classifyIntake(w, [chosen], (_ws, fn) => fn(db));
    expect((await db.query('SELECT * FROM mn_scope_members WHERE meeting_id=$1', [chosen])).rowCount).toBe(1);
    // Reuse a quoted company and a named task, then invalidate both sides on cancellation.
    const shortCompany = randomUUID(), shortName = '青帆', pair = [randomUUID(), randomUUID()];
    await db.query("INSERT INTO content_entities VALUES($1,'company',$2,'{}')", [shortCompany, shortName]);
    const shortLinks = async () => (await db.query(
      `SELECT m.meeting_id FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1
       WHERE m.workspace_id=$1 AND s.name=$2 AND s.kind='client' AND s.metadata->>'ownerEntity'=$3`,
      [w, shortName, shortCompany],
    )).rowCount;
    for (const [i, id] of pair.entries()) {
      const runId = randomUUID(), task = '联系青帆核对图纸';
      const quote = i ? '青帆今天确认了灯箱。' : '青帆周四验收展板。';
      const action = '明天需要核对图纸。';
      const analysis = { _generated: { by: 'staged', runId }, summary: { actionItems: [{ what: task }] } };
      await db.query(
        "INSERT INTO assets(id,workspace_id,title,content,metadata) VALUES($1,$2,'跟进',$3,$4)",
        [id, w, [quote, action, '青帆提出交付要求。'].join('\n\n'), JSON.stringify({ analysis })],
      );
      await db.query(
        `INSERT INTO content_facts(id,asset_id,subject,predicate,object,context,is_current)
         VALUES(gen_random_uuid(),$1,$2,'确认','工作安排',$3,true)`,
        [id, shortName, JSON.stringify({
          meetingId: id, source: 'staged', runId, subjectEntityId: shortCompany, anchorTurns: [1], quote,
        })],
      );
      if (i) await db.query(
        `INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,source,anchor_turns,
          evidence_refs,created_at,updated_at,node_status,confidentiality,state)
          VALUES(gen_random_uuid(),$1,$2,$3,'staged','{2}',$4,now(),now(),'active','internal','on_track')`,
        [w, id, task, JSON.stringify([{ turn: 2, quote: action }])],
      );
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded',$4,now())", [
        runId, w, id, JSON.stringify({ staged: { stage3: { groups: 4, failedGroups: 0 }, stage5: { analysis: 'written' } } }),
      ]);
      await reconcileTags(db, w);
      expect(await shortLinks()).toBe(i ? 2 : 0);
    }
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query("UPDATE mn_commitments SET state='cancelled' WHERE workspace_id=$1 AND meeting_id=$2", [w, pair[1]]);
    await reconcileTags(db, w);
    expect(await shortLinks()).toBe(0);
    // A reviewed alias leaves a merged candidate behind. A renamed primary does not grant an alias.
    const owner = randomUUID(),
      entry = randomUUID(),
      renamed = randomUUID();
    const first = randomUUID(),
      second = randomUUID();
    await db.query(
      `INSERT INTO mn_scopes(workspace_id,id,name,kind) VALUES
       ($1,$2,'海鸟社','client'),($1,$3,'南山新社','client')`,
      [w, owner, renamed],
    );
    await db.query(
      `INSERT INTO kernel_registry_entries(workspace_id,id,name,kind,role,state,external_key,merged_into)
       VALUES ($1,$2,'海鸟社','scope','client','confirmed',$3,NULL),
       ($1,gen_random_uuid(),'银鸥社','scope','client','merged',NULL,$2),
       ($1,gen_random_uuid(),'南山旧社','scope','client','confirmed',$4,NULL)`,
      [w, entry, 'mn_scope:' + owner, 'mn_scope:' + renamed],
    );
    await db.query("INSERT INTO kernel_registry_aliases VALUES ($1,$2,'银鸥社')", [entry, w]);
    await db.query(`INSERT INTO mn_people VALUES ($1,'陆远航','{}','{}'),($2,'银鸥社','{}','{}')`, [
      w,
      other,
    ]);
    await db.query(
      `INSERT INTO assets(workspace_id,id,title,content) VALUES
       ($1,$2,'交付','合作方：银鸥社、南山旧社、陆远航。'),
       ($1,$3,'跟进','相关方：南山旧社、陆远航。')`,
      [w, first, second],
    );
    const aliases = async () =>
      (
        await db.query(
          'SELECT meeting_id,scope_id FROM mn_scope_members WHERE workspace_id=$1 AND meeting_id IN ($2,$3)',
          [w, first, second],
        )
      ).rows;
    await reconcileTags(db, w);
    expect(await aliases()).toEqual([{ meeting_id: first, scope_id: owner }]);
    expect(
      (
        await db.query(
          "SELECT id FROM mn_scopes WHERE workspace_id=$1 AND name IN ('银鸥社','南山旧社','陆远航')",
          [w],
        )
      ).rowCount,
    ).toBe(0);
    await db.query('DELETE FROM mn_scope_members WHERE workspace_id=$1 AND meeting_id=$2 AND scope_id=$3', [
      w,
      first,
      owner,
    ]);
    await reconcileTags(db, w);
    await reconcileTags(db, w);
    expect(await aliases()).toEqual([]);
    // No project field or title in the new meeting. Decisions and commitments
    // must still agree after excluding the nearest business day.
    const boat = randomUUID(),
      play = randomUUID(),
      target = randomUUID(),
      taskId = randomUUID();
    const decision = '维修船舱底部的防水涂层',
      task = '交付防水涂层现场照片';
    await db.query(
      "INSERT INTO mn_scopes(id,workspace_id,kind,name) VALUES($1,$3,'project','船舱'),($2,$3,'project','剧场')",
      [boat, play, w],
    );
    const history = [
      decision + '，' + task + '用于验收',
      decision + '并现场拍照',
      task + '和船舱施工记录',
      '排练儿童剧的谢幕动作',
      '排练儿童剧开场及谢幕',
    ];
    const examples = history.map(() => randomUUID());
    for (const [i, text] of [decision + '。\n\n' + task + '。', ...history].entries()) {
      const id = i ? examples[i - 1] : target;
      await db.query(
        "INSERT INTO assets(workspace_id,id,title,content,metadata) VALUES($1,$2,'工作讨论',$3,jsonb_build_object('date',$4::text))",
        [w, id, text, '2026-03-0' + (i + 1)],
      );
      if (i)
        await db.query(
          'INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id,bound_by) VALUES($1,$2,$3,$4)',
          [w, i <= 3 ? boat : play, id, randomUUID()],
        );
    }
    await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded','{}',now())", [
      randomUUID(),
      w,
      target,
    ]);
    await db.query(
      `INSERT INTO mn_decisions(id,workspace_id,meeting_id,title,source,anchor_turns,metadata,created_at,updated_at,node_status,confidentiality,is_current)
      VALUES(gen_random_uuid(),$1,$2,$3,'staged','{1}',$4,now(),now(),'active','internal',true)`,
      [w, target, decision, JSON.stringify({ quote: decision })],
    );
    await db.query(
      `INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,source,anchor_turns,evidence_refs,created_at,updated_at,node_status,confidentiality,state)
      VALUES($1,$2,$3,$4,'staged','{2}',$5,now(),now(),'active','internal','on_track')`,
      [taskId, w, target, task, JSON.stringify([{ turn: 2, quote: task }])],
    );
    const marked = async () =>
      (
        await db.query('SELECT scope_id FROM mn_scope_members WHERE workspace_id=$1 AND meeting_id=$2', [
          w,
          target,
        ])
      ).rows;
    await reconcileTags(db, w);
    expect(await marked()).toEqual([{ scope_id: boat }]);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [w, examples[0]]);
    await reconcileTags(db, w);
    expect(await marked()).toEqual([]);
    await db.query('UPDATE assets SET is_hidden=false WHERE workspace_id=$1 AND id=$2', [w, examples[0]]);
    await reconcileTags(db, w);
    expect(await marked()).toEqual([{ scope_id: boat }]);
    await db.query("UPDATE mn_commitments SET state='cancelled' WHERE workspace_id=$1 AND id=$2", [
      w,
      taskId,
    ]);
    await reconcileTags(db, w);
    expect(await marked()).toEqual([]);
    await db.query(
      'INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id,bound_by) VALUES($1,$2,$3,$4)',
      [w, play, target, randomUUID()],
    );
    await db.query("UPDATE mn_commitments SET state='on_track' WHERE workspace_id=$1 AND id=$2", [w, taskId]);
    await reconcileTags(db, w);
    expect(await marked()).toEqual([{ scope_id: play }]);

    // A third independent named business statement can establish a company without a title.
    const namedFirm = randomUUID(), firmName = '碧舟';
    const fleet = [randomUUID(), randomUUID(), randomUUID()];
    await db.query("INSERT INTO content_entities VALUES($1,'company',$2,'{}')", [namedFirm, firmName]);
    const firmLinks = async () =>
      (await db.query(
        `SELECT m.meeting_id FROM mn_scope_members m JOIN mn_scopes s ON s.id=m.scope_id AND s.workspace_id=$1
         WHERE m.workspace_id=$1 AND s.kind='client' AND s.name=$2 AND s.metadata->>'ownerEntity'=$3`,
        [w, firmName, namedFirm],
      )).rowCount;
    for (const [i, id] of fleet.entries()) {
      const runId = randomUUID(), task = ['甲板', '机舱', '舷窗'][i];
      const quote = firmName + '已经确认了' + task + '的维修合同。';
      const content = '<!-- 导入说明 -->\n\n' + quote + '\n\n' + firmName + '明天复核' + task + '的预算。';
      await db.query("INSERT INTO assets(id,workspace_id,title,content,metadata) VALUES($1,$2,'维修会',$3,'{}')",
        [id, w, content]);
      await db.query(
        `INSERT INTO content_facts(id,asset_id,subject,predicate,object,context,is_current)
          VALUES(gen_random_uuid(),$1,$2,'确认',$3,$4,true)`,
        [id, firmName, task, JSON.stringify({
          meetingId: id, source: 'staged', runId, subjectEntityId: namedFirm, anchorTurns: [2], quote,
        })],
      );
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded','{}',now())",
        [runId, w, id]);
      await reconcileTags(db, w);
      expect(await firmLinks()).toBe(i === 2 ? 3 : 0);
    }
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE content_facts SET is_current=false WHERE asset_id=$1', [fleet[0]]);
    await reconcileTags(db, w);
    expect(await firmLinks()).toBe(0);
    await db.query('UPDATE content_facts SET is_current=true WHERE asset_id=$1', [fleet[0]]);
    await reconcileTags(db, w);
    expect(await firmLinks()).toBe(3);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [w, fleet[2]]);
    await reconcileTags(db, w);
    expect(await firmLinks()).toBe(0);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    // A disjoint name-only group needs an independent, extracted and spoken identity.
    const supplier = randomUUID(), brand = '橡湾';
    const visits = Array.from({ length: 5 }, () => randomUUID());
    await db.query("INSERT INTO content_entities VALUES($1,'company',$2,'{}')", [supplier, brand]);
    const countVisits = async () =>
      (await db.query(
        `SELECT s.id FROM mn_scopes s JOIN mn_scope_members m ON m.scope_id=s.id AND m.workspace_id=$1
         WHERE s.workspace_id=$1 AND s.name=$2 AND s.kind='client' AND s.metadata->>'origin'='adr008'
           AND s.metadata->>'ownerEntity' IS NULL`, [w, brand],
      )).rowCount;
    for (const [i, id] of visits.entries()) {
      const runId = randomUUID(), task = ['栈桥', '码头', '甲板', '机舱', '舷窗'][i];
      const quote = brand + '已经确认了' + task + '的维修合同。';
      const content = i < 2 ? quote : quote + '\n\n' + brand + '明天复核' + task + '的预算。';
      await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'维修会',$3)", [id, w, content]);
      if (i === 1) continue;
      await db.query(
        `INSERT INTO content_facts(id,asset_id,subject,predicate,object,context,is_current)
         VALUES(gen_random_uuid(),$1,$2,'确认',$3,$4,true)`,
        [id, brand, task, JSON.stringify({
          meetingId: id, source: 'staged', runId, subjectEntityId: supplier, anchorTurns: [1], quote,
        })],
      );
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded','{}',now())", [runId, w, id]);
    }
    // The first two spoken names arrive during this night's extraction.
    await db.query("UPDATE workspaces SET settings=jsonb_set(settings,'{storylineAutomation,suggestions}','false') WHERE id=$1", [w]);
    await runScopeSuggestAll(async () => ({ rows: [{ id: w }] }), {
      tx: async (_, fn) => fn(db),
      logError: (err) => { throw err; },
      refreshCandidates: async (ws) => {
        await db.query(
          `INSERT INTO mn_scope_extractions SELECT workspace_id,id::uuid,$3,
           md5(concat_ws(chr(10),title,left(content,1600))) FROM assets WHERE workspace_id=$1 AND id=ANY($2::text[])`,
          [ws, visits.slice(0, 2), JSON.stringify([{ kind: 'client', name: brand }])],
        );
        return {};
      },
    });
    await db.query("UPDATE workspaces SET settings=settings #- '{storylineAutomation,suggestions}' WHERE id=$1", [w]);
    expect(await countVisits()).toBe(5);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE content_facts SET is_current=false WHERE asset_id=$1', [visits[0]]);
    await reconcileTags(db, w);
    expect(await countVisits()).toBe(2);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    // Corroborate the original title beyond the preview and retract on conflicting evidence.
    const embankment = randomUUID(),
      followup = randomUUID();
    await db.query("INSERT INTO mn_scopes(id,workspace_id,kind,name) VALUES($1,$2,'project','北岸防洪')", [
      embankment,
      w,
    ]);
    const notes = '旧'.repeat(18000) + '\n\n北岸防洪由甲组承接泵站安装。\n\n本周把北岸防洪的复测交给乙组。';
    await db.query(
      `INSERT INTO assets(id,workspace_id,title,content,metadata)
      VALUES($1,$2,'设备例会',$3,'{"originalTitle":"关于北岸防洪的验收讨论","titleSource":"summary"}')`,
      [followup, w, notes],
    );
    const checkTitle = async () => {
      await reconcileTags(db, w);
      return (
        await db.query('SELECT scope_id FROM mn_scope_members WHERE workspace_id=$1 AND meeting_id=$2', [
          w,
          followup,
        ])
      ).rows;
    };
    expect(await checkTitle()).toEqual([]);
    await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded','{}',now())", [
      randomUUID(),
      w,
      followup,
    ]);
    expect(await checkTitle()).toEqual([{ scope_id: embankment }]);
    expect((await reconcileTags(db, w)).changes).toBe(0);
    await db.query('UPDATE assets SET content=$1 WHERE workspace_id=$2 AND id=$3', [
      notes + '\n\n后续不属于北岸防洪。',
      w,
      followup,
    ]);
    expect(await checkTitle()).toEqual([]);
    await db.query(
      "UPDATE assets SET title=metadata->>'originalTitle',metadata=metadata-'originalTitle',content=$1 WHERE workspace_id=$2 AND id=$3",
      [notes, w, followup],
    );
    expect(await checkTitle()).toEqual([]);
    // The generated display title must not remove a still-verifiable named participant.
    const group = randomUUID(), leaf = randomUUID(), review = randomUUID();
    await db.query(`INSERT INTO mn_scopes(id,workspace_id,kind,name,status,description,parent_scope_id,created_at)
      VALUES ($1,$3,'client','上级单位','active','管理方',null,now()-interval '2 days'),
             ($2,$3,'client','蓝桥剧社','active','供应方',$1,now()-interval '1 day')`, [group,leaf,w]);
    const original = '蓝桥剧社 对接沟通';
    const sourceText = ['蓝桥剧社 提供首批图纸。','周五由 蓝桥剧社 复核细节。','请 蓝桥剧社 安排交付计划。'].join('\n\n');
    await db.query("INSERT INTO assets(id,workspace_id,title,content,metadata) VALUES($1,$2,'设计讨论',$3,$4)",
      [review,w,sourceText,JSON.stringify({titleSource:'summary',originalTitle:original})]);
    const readTags = async () => {
      await reconcileTags(db,w);
      return (await db.query('SELECT scope_id FROM mn_scope_members WHERE workspace_id=$1 AND meeting_id=$2',[w,review])).rows;
    };
    expect(await readTags()).toEqual([]);
    await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded','{}',now())",[randomUUID(),w,review]);
    expect(await readTags()).toEqual([{scope_id:leaf}]);
    expect((await reconcileTags(db,w)).changes).toBe(0);
    await db.query('UPDATE assets SET content=$3 WHERE workspace_id=$1 AND id=$2',
      [w,review,sourceText+'\n\n'+'填'.repeat(17000)+'。蓝桥剧社 不参与此次对接。']);
    expect(await readTags()).toEqual([]);
    await db.query('UPDATE assets SET content=$3 WHERE workspace_id=$1 AND id=$2',[w,review,sourceText]);
    expect(await readTags()).toEqual([{scope_id:leaf}]);
    await db.query("UPDATE assets SET metadata=metadata-'titleSource' WHERE workspace_id=$1 AND id=$2",[w,review]);
    expect(await readTags()).toEqual([]);
    // Confirmed primary names need no free-text description. No membership
    // may survive removal of the independent utterances or the registry entry.
    const directClient = randomUUID(), talk = randomUUID(), primaryClientRecord = randomUUID();
    const talkText = [
      '说话人 1 00:00:00\n今天请山岚工坊 协调舞台图纸。',
      '说话人 2 00:00:30\n山岚工坊 确认之后我们安排运输。',
      '说话人 1 00:01:30\n明天山岚工坊 会签收设备。',
    ].join('\n');
    await db.query(`INSERT INTO mn_scopes(id,workspace_id,kind,name,created_at)
      VALUES($1,$2,'client','山岚工坊',now()-interval '2 days')`,[directClient,w]);
    await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'山岚工坊 设计讨论',$3)",[talk,w,talkText]);
    await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded','{}',now())",[randomUUID(),w,talk]);
    const readTalk = async () => {
      await reconcileTags(db,w);
      return (await db.query('SELECT scope_id FROM mn_scope_members WHERE workspace_id=$1 AND meeting_id=$2',[w,talk])).rows;
    };
    expect(await readTalk()).toEqual([]);
    await db.query(`INSERT INTO kernel_registry_entries(id,workspace_id,name,state,kind,role,external_key,created_at)
      VALUES($1,$2,'山岚工坊','confirmed','scope','client',$3,now()-interval '1 day')`,[primaryClientRecord,w,'mn_scope:'+directClient]);
    expect(await readTalk()).toEqual([{scope_id:directClient}]);
    expect((await reconcileTags(db,w)).changes).toBe(0);
    await db.query("UPDATE assets SET title='设计讨论',metadata=$3 WHERE workspace_id=$1 AND id=$2",
      [w,talk,JSON.stringify({titleSource:'summary',originalTitle:'山岚工坊 设计讨论'})]);
    expect(await readTalk()).toEqual([{scope_id:directClient}]);
    await db.query("UPDATE assets SET content=$3 WHERE workspace_id=$1 AND id=$2",[w,talk,talkText.replace('说话人 2','说话人 1')]);
    expect(await readTalk()).toEqual([]);
    await db.query('UPDATE assets SET content=$3 WHERE workspace_id=$1 AND id=$2',[w,talk,talkText]);
    expect(await readTalk()).toEqual([{scope_id:directClient}]);
    await db.query("UPDATE kernel_registry_entries SET state='rejected' WHERE workspace_id=$1 AND id=$2",[w,primaryClientRecord]);
    expect(await readTalk()).toEqual([]);

    // A registry identity alone must not create a Scope. Each meeting must
    // independently name it in the original heading and decision evidence.
    const organization = randomUUID();
    const namedMeetings = [randomUUID(), randomUUID()];
    const orgName = '星港制造';
    await db.query(`INSERT INTO kernel_registry_entries(id,workspace_id,name,state,kind,role,created_at)
      VALUES($1,$2,$3,'confirmed','entity','org',now()-interval '2 days')`,[organization,w,orgName]);
    const decisionLinks = async () => {
      await reconcileTags(db,w);
      return (await db.query(`SELECT s.id FROM mn_scopes s JOIN mn_scope_members m ON m.scope_id=s.id AND m.workspace_id=$1
        WHERE s.workspace_id=$1 AND s.name=$2 AND s.kind='client' AND m.meeting_id=ANY($3::uuid[])`,
        [w,orgName,namedMeetings])).rows.map(r=>r.id);
    };
    for(const [i,id] of namedMeetings.entries()) {
      const task = i ? '运输入场' : '设备采购';
      const quote = orgName+'已批准'+task;
      const body = quote+'。\n\n'+orgName+(i?'安排车辆停放位置。':'负责核对采购预算。');
      await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,$3,$4)",[id,w,orgName+task,body]);
      await db.query("INSERT INTO mn_runs VALUES($1,$2,'meeting',$3,'mn','succeeded','{}',now())",[randomUUID(),w,id]);
      await db.query(`INSERT INTO mn_decisions(id,workspace_id,meeting_id,title,source,anchor_turns,metadata,
        created_at,updated_at,node_status,confidentiality,is_current)
        VALUES(gen_random_uuid(),$1,$2,$3,'staged','{1}',$4,now(),now(),'active','internal',true)`,
        [w,id,(i?'':orgName)+'确认'+task,JSON.stringify({quote})]);
      if(!i) expect(await decisionLinks()).toEqual([]);
    }
    const paired = await decisionLinks();
    expect(paired.length).toBe(2);
    expect(paired[0]).toBe(paired[1]);
    expect(await decisionLinks()).toEqual(paired);
    await db.query("UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2",[w,namedMeetings[0]]);
    expect(await decisionLinks()).toEqual([]);
    await db.query("UPDATE assets SET is_hidden=false WHERE workspace_id=$1 AND id=$2",[w,namedMeetings[0]]);
    expect(await decisionLinks()).toEqual(paired);
    await db.query("UPDATE kernel_registry_entries SET state='rejected' WHERE workspace_id=$1 AND id=$2",[w,organization]);
    expect(await decisionLinks()).toEqual([]);
    // A valid input hash does not make an old hidden extraction visible.
    const hiddenSample = randomUUID();
    await db.query("INSERT INTO assets(id,workspace_id,title,content) VALUES($1,$2,'周会',$3)", [
      hiddenSample, w, '北<!--甲方\n隐山集团-->岭。明海集团到场。<!--另一条-->继续讨论。<!--尾注集团',
    ]);
    await db.query(
      "INSERT INTO mn_scope_extractions SELECT workspace_id,id::uuid,$3,md5(concat_ws(chr(10),title,left(content,1600))) FROM assets WHERE workspace_id=$1 AND id=$2",
      [w, hiddenSample, JSON.stringify(['北岭', '隐山集团', '明海集团', '尾注集团'].map(name => ({ kind: 'client', name })))],
    );
    const visibleSample = await readGrowthInputs(db, w, null, new Set([hiddenSample]));
    expect(visibleSample.meetings[0].names).toEqual([{ kind: 'client', name: '明海集团' }]);
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
