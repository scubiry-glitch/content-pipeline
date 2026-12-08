import { createHash } from 'node:crypto';
import { z } from 'zod';
import { attachTopic, createEntry, matchEntries } from '../../../kernel/registry/index.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { readContentModelJobOutput, runContentModelJob, type ModelJobInput } from '../model/jobs.js';
import { issueMatcher } from '../storylines/aggregation.js';
import { loadCatalog } from '../storylines/aggregationRepository.js';
import type { StorylineQueryClient as Db } from '../storylines/repository.js';
import { questionSetHash } from '../storylines/semanticMerge.js';
import type { LLMAdapter } from '../types.js';
import { hasScope, lockTopics, topicAssignmentsReady } from './review.js';

const policySchema = z.object({
  enabled: z.literal(true),
  dailyLimit: z.number().int().min(0).max(2147483647),
  includeActiveProjects: z.boolean().optional(),
  scopeIds: z.array(
    z
      .string()
      .uuid()
      .transform((id) => id.toLowerCase()),
  ),
  candidateLimit: z.number().int().min(0).max(10).default(10),
});
type Question = {
  id: string;
  text: string;
  meetingId: string | null;
  lastMeeting: string | null;
  at: string | null;
  status: string;
  timesRaised: number;
};
type Axis = { id: string; name: string; axis: string };
const proposals = z
  .object({
    topics: z
      .array(
        z
          .object({
            name: z.string().trim().min(2).max(100),
            questionIds: z.array(z.string().uuid()).min(1),
            axisIds: z.array(z.string().uuid()).max(30),
          })
          .strict(),
      )
      .max(10),
  })
  .strict();
type Proposals = z.infer<typeof proposals>['topics'];

async function prepare(db: Db, ws: string, scope: string) {
  if (!(await hasScope(db, ws, scope))) return;
  const {
    rows: [row],
  } = await db.query(
    "SELECT settings->'contentLibraryModelJobs'->'topic_candidates' policy FROM workspaces WHERE id=$1",
    [ws],
  );
  const cfg = policySchema.safeParse(row?.policy);
  const allowed = cfg.success && (cfg.data.scopeIds.includes(scope) || (cfg.data.includeActiveProjects &&
    (await db.query("SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2 AND kind='project' AND status='active'", [ws, scope])).rows.length > 0));
  if (!cfg.success || !allowed || !(await topicAssignmentsReady(db)))
    return { enabled: false as const };
  const questions: Question[] = (
    await db.query(
      `SELECT q.id::text,q.text,
 (SELECT m.meeting_id::text FROM mn_scope_members m WHERE m.scope_id=$2 AND m.meeting_id=q.first_meeting LIMIT 1) AS "meetingId",
 (SELECT m.meeting_id::text FROM mn_scope_members m WHERE m.scope_id=$2 AND m.meeting_id=q.last_meeting LIMIT 1) AS "lastMeeting",
 q.status,q.times_raised AS "timesRaised"
 FROM v_question_ledger q WHERE q.workspace_id=$1 AND $2=ANY(q.scope_ids)
 AND (q.created_at BETWEEN now()-interval '24 hours' AND now()
 OR (q.times_raised>1 AND q.last_meeting IS DISTINCT FROM q.first_meeting AND q.updated_at BETWEEN now()-interval '24 hours' AND now()
     AND EXISTS(SELECT 1 FROM v_mn_meeting m WHERE m.workspace_id=q.workspace_id AND m.id::text=q.last_meeting::text
       AND m.meeting_date BETWEEN now()-interval '24 hours' AND now()))
 OR EXISTS(SELECT 1 FROM mn_relations r WHERE r.workspace_id=q.workspace_id AND r.rel IN ('resolves','re_raises') AND r.status='active'
 AND r.dst_type='mn.question' AND r.dst_id=q.id AND r.updated_at BETWEEN now()-interval '24 hours' AND now()))
 ORDER BY q.id`,
      [ws, scope],
    )
  ).rows.map((q) => ({ ...q, at: null }) as Question);
  const match = issueMatcher(await loadCatalog(db, ws)),
    unmatched: Question[] = [],
    rules: { id: string; topic: string }[] = [];
  for (const q of questions) {
    const issues = match({ id: q.id, title: q.text, subjects: [], at: null, kind: 'meeting_question' });
    if (!issues.length) unmatched.push(q);
    for (const issue of issues) rules.push({ id: q.id, topic: issue.id });
  }
  const existing = (
    await db.query(
      'SELECT DISTINCT question_id::text id FROM content_question_topics WHERE workspace_id=$1 AND scope_id=$2 AND question_id=ANY($3::uuid[])',
      [ws, scope, unmatched.map((q) => q.id)],
    )
  ).rows;
  const covered = new Set<string>(existing.map((r) => r.id));
  const axes: Axis[] = (
    await db.query(
      `SELECT id,name,axis FROM kernel_registry_entries WHERE kind='axis' AND state='confirmed'
 AND (workspace_id=$1 OR workspace_id IN(SELECT id FROM _shared_workspace_ids)) ORDER BY id`,
      [ws],
    )
  ).rows as Axis[];
  const current = await db.query(
    `SELECT count(*)::int n FROM kernel_registry_entries WHERE workspace_id=$1 AND kind='topic'
 AND external_key LIKE 'daily-topic:%' AND (created_at AT TIME ZONE 'UTC')::date=(now() AT TIME ZONE 'UTC')::date`,
    [ws],
  );
  const spare = Math.max(0, cfg.data.candidateLimit - current.rows[0].n);
  const input: ModelJobInput = {
    workspaceId: ws,
    job: 'topic_candidates',
    revision: questionSetHash(unmatched),
    system:
      '将同一范围内指向同一待决事项的问题归纳成待审议题。只返回 JSON {"topics":[{"name":"议题名","questionIds":[],"axisIds":[]}]}。questionIds 和 axisIds 必须逐字复制输入中的 UUID，不能输出名称、序号或额外字段。每个问题最多选一次，只引用输入中的标识；从人员、项目、知识三轴选择确实相关的位置，允许留空。最多十项。',
    prompt: JSON.stringify({
      scopeId: scope,
      questions: unmatched.map((q) => ({
        id: q.id,
        text: q.text,
        meetingId: q.meetingId,
        lastMeeting: q.lastMeeting,
        status: q.status,
        timesRaised: q.timesRaised,
      })),
      axes,
    }),
    options: { temperature: 0, maxTokens: 4000, responseFormat: 'json' },
  };
  return { enabled: true as const, unmatched, rules, covered, axes, input, spare };
}
type Ready = Extract<Awaited<ReturnType<typeof prepare>>, { enabled: true }>;
function parse(raw: string, data: Ready) {
  const output = proposals.parse(JSON.parse(raw)).topics;
  const ids = new Set(data.unmatched.map((q) => q.id)),
    axes = new Set(data.axes.map((a) => a.id)),
    seen = new Set<string>();
  for (const group of output) {
    if (group.axisIds.some((id) => !axes.has(id))) throw Error('Unknown suggested axis');
    for (const id of group.questionIds) {
      if (!ids.has(id) || seen.has(id)) throw Error('Invalid suggested question');
      seen.add(id);
    }
  }
  return output;
}
async function addQuestions(
  db: Db,
  ws: string,
  scope: string,
  topic: string,
  ids: string[],
  origin: 'rule' | 'model',
) {
  const result = await db.query(
    `INSERT INTO content_question_topics(workspace_id,scope_id,question_id,topic_id,origin)
 SELECT $1,$2,id,$3,$5 FROM unnest($4::uuid[]) ids(id) ON CONFLICT DO NOTHING RETURNING question_id`,
    [ws, scope, topic, ids, origin],
  );
  return result.rows.length;
}
async function saveProposals(db: Db, ws: string, scope: string, data: Ready, groups: Proposals) {
  let created = 0,
    proposed = 0;
  for (const group of groups) {
    const ids = group.questionIds.filter((id) => !data.covered.has(id));
    if (!ids.length) continue;
    const confirmed = await matchEntries(db, ws, { kind: 'topic', name: group.name });
    if (confirmed.length > 1) continue;
    let topic = confirmed[0];
    if (!topic) {
      const existing = await db.query(
        `SELECT id,state FROM kernel_registry_entries WHERE workspace_id=$1 AND kind='topic' AND role='issue'
      AND (name_key=kernel_registry_key($2) OR external_key=$3) ORDER BY id`,
        [ws, group.name, externalKey(group.name)],
      );
      if (existing.rows.length > 1) continue;
      topic = existing.rows[0];
      if (topic && topic.state !== 'candidate') continue;
      if (!topic) {
        if (created >= data.spare) continue;
        topic = await createEntry(db, ws, {
          kind: 'topic',
          role: 'issue',
          name: group.name,
          externalKey: externalKey(group.name),
        });
        created++;
      }
    }
    proposed += await addQuestions(db, ws, scope, topic.id, ids, 'model');
    for (const axis of new Set(group.axisIds)) await attachTopic(db, ws, topic.id, axis, 'proposed');
  }
  return { created, proposed };
}
function externalKey(name: string) {
  return (
    'daily-topic:' +
    createHash('sha256').update(name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')).digest('hex')
  );
}
export async function runScopeTopicCandidates(ws: string, scope: string, provider?: LLMAdapter) {
  const first = await withWorkspaceTx(ws, async (db) => {
    await lockTopics(db, ws);
    const data = await prepare(db, ws, scope);
    if (!data || !data.enabled) return data;
    const matches = await db.query(
      `INSERT INTO content_question_topics(workspace_id,scope_id,question_id,topic_id,origin)
     SELECT $1,$2,id,topic,'rule' FROM unnest($3::uuid[],$4::uuid[]) rules(id,topic)
     ON CONFLICT DO NOTHING RETURNING question_id`,
      [ws, scope, data.rules.map((r) => r.id), data.rules.map((r) => r.topic)],
    );
    const matched = matches.rows.length;
    return { ...data, matched };
  });
  if (!first) return;
  const counts = { calls: 0, created: 0, proposed: 0 };
  if (!first.enabled) return { ...counts, status: 'disabled' };
  counts.proposed = first.matched;
  if (!first.unmatched.some((q) => !first.covered.has(q.id))) return { ...counts, status: 'matched' };
  // Cached suggestions may still attach an existing candidate in another scope after the cap is reached.
  const job = first.spare
    ? await runContentModelJob(first.input, {
        provider,
        validate: (raw) => {
          parse(raw, first);
        },
      })
    : await withWorkspaceTx(ws, async (db) => {
        const output = await readContentModelJobOutput(db, first.input, provider);
        return output === undefined
          ? { status: 'candidate_limit' as const, calls: 0 }
          : { status: 'cached' as const, calls: 0, output };
      });
  counts.calls = job.calls;
  if (!('output' in job) || job.output === undefined) return { ...counts, status: job.status };
  const raw = job.output;
  return withWorkspaceTx(ws, async (db) => {
    await lockTopics(db, ws);
    const latest = await prepare(db, ws, scope);
    if (!latest?.enabled || latest.input.prompt !== first.input.prompt) return { ...counts, status: 'changed' };
    const saved = await saveProposals(db, ws, scope, latest, parse(raw, latest));
    return {
      created: saved.created,
      proposed: counts.proposed + saved.proposed,
      calls: counts.calls,
      status: job.status,
    };
  });
}
async function candidateScopes(db: Db, ws: string, policy: z.infer<typeof policySchema>) {
  const ids = new Set(policy.scopeIds);
  if (policy.includeActiveProjects) {
    const projects = await db.query("SELECT id FROM mn_scopes WHERE workspace_id=$1 AND kind='project' AND status='active' ORDER BY id", [ws]);
    for (const project of projects.rows) ids.add(project.id);
  }
  return [...ids];
}

export async function generateWorkspaceCandidates(db: Db, ws: string, scope?: string | null) {
  const { rows } = await db.query("SELECT settings->'contentLibraryModelJobs'->'topic_candidates' AS policy FROM workspaces WHERE id=$1", [ws]);
  const cfg = policySchema.safeParse(rows[0]?.policy);
  if (!cfg.success) return { status: 'disabled', scopes: 0, created: 0, calls: 0 };
  const allowed = await candidateScopes(db, ws, cfg.data);
  const ids = scope ? allowed.filter(id => id === scope) : allowed;
  let created = 0, calls = 0;
  const states = new Set<string>();
  for (const id of ids) {
    const result = await runScopeTopicCandidates(ws, id);
    if (!result) continue;
    states.add(result.status);
    created += result.created;
    calls += result.calls;
  }
  const issue = ['failed','limited','in_flight','disabled','candidate_limit'].find(state => states.has(state));
  return { status: issue ?? (created ? 'generated' : 'reviewed'), scopes: ids.length, created, calls };
}

export async function runDailyTopicCandidates(db: Db, provider?: LLMAdapter) {
  const totals = { scopes: 0, calls: 0, created: 0, errors: 0 };
  const tenants =
    await db.query(`SELECT id,settings->'contentLibraryModelJobs'->'topic_candidates' policy FROM workspaces
 WHERE settings->'contentLibraryModelJobs'->'topic_candidates'->'enabled'='true'::jsonb ORDER BY id`);
  for (const tenant of tenants.rows) {
    const cfg = policySchema.safeParse(tenant.policy);
    if (!cfg.success) continue;
    for (const scope of await candidateScopes(db, tenant.id, cfg.data)) {
      try {
        const r = await runScopeTopicCandidates(tenant.id, scope, provider);
        if (r) {
          totals.scopes++;
          totals.calls += r.calls;
          totals.created += r.created;
          if (r.status === 'failed') totals.errors++;
        }
      } catch (error) {
        totals.errors++;
        console.warn(
          '[content-library] daily topic scope failed',
          scope,
          error instanceof Error ? error.message : error,
        );
      }
    }
  }
  return totals;
}
