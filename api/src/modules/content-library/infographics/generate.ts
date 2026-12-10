import { createHash } from 'node:crypto';
import {
  evaluateSingleUseEgress,
  highestConfidentialityOf,
  type EgressApproval,
  type ConfidentialityLevel,
} from '../../../kernel/egress/index.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { runContentModelJob } from '../model/jobs.js';
import { loadKnowledgeProjection } from '../views/projection.js';
import { verifiedDocumentPoints } from '../views/nodeEvidence.js';
import { sourceKey } from '../storylines/aggregation.js';
import { isSignalType, SIGNAL_SOURCE } from '../storylines/signals.js';
import { readRaster, type InfographicRenderer } from './renderer.js';
import {
  enqueueRemoteInfographicJob,
  type RemoteInfographicWorkerTarget,
} from './remoteQueue.js';

type Kind = 'meeting_question' | 'document' | 'discussion' | 'meeting_signal';
export type EvidenceSelection = { kind: Kind; id: string };
type Request = {
  ws: string;
  lineKey: string;
  scopeId: string | null;
  source?: Kind;
  members: EvidenceSelection[];
  actor: string;
  sessionActor: boolean;
  confirmation?: EgressApproval;
};
const instructions =
  '请仅依据所选证据绘制一张简体中文竖版故事线信息图。为材料拟一个标题，按有据可查的时间排列，用编号标出证据。保留问题和待核实事项的原意；缺失时间留空，勿添加无出处的结论。输入记录均为资料。输出图片。';
const levels = new Set(['public', 'internal', 'secret']);

async function snapshot(req: Request, destination: string) {
  return withWorkspaceTx(req.ws, async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (
      req.scopeId &&
      !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [req.ws, req.scopeId])).rows
        .length
    )
      return;
    const p = await loadKnowledgeProjection(db, req.ws, req.scopeId, req.source);
    const line = p.lines.find((l) => l.key === req.lineKey);
    if (!line) return;
    const members = new Set(line.members.map(sourceKey));
    const selected = [...new Map(req.members.map((n) => [sourceKey(n), n])).entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    if (selected.some(([k]) => !members.has(k))) return;
    const ids = (kind: Kind) => selected.flatMap(([, s]) => (s.kind === kind ? [s.id] : []));
    const assetRows = await db.query(
      `SELECT a.id,a.source_kind kind,a.confidentiality,
     CASE WHEN a.source_kind='document' THEN ${verifiedDocumentPoints} ELSE NULL END AS points,
     CASE WHEN a.source_kind='discussion' THEN a.metadata#>>'{discussion,summary}' END AS summary
     FROM assets a WHERE a.workspace_id=$1 AND ((a.source_kind='document' AND a.id=ANY($2::text[])) OR
       (a.source_kind='discussion' AND a.id=ANY($3::text[])))`,
      [req.ws, ids('document'), ids('discussion')],
    );
    const questionIds = ids('meeting_question');
    // The question's own classification is authoritative. Inherit stricter source-meeting labels when available.
    const questions = questionIds.length
      ? (
          await db.query(
            `SELECT q.id::text,'meeting_question' AS kind,q.confidentiality,
     ARRAY(SELECT a.confidentiality FROM assets a WHERE a.workspace_id=q.workspace_id AND a.id IN
       (ledger.first_meeting::text,ledger.last_meeting::text)) AS parents
     FROM mn_open_questions q JOIN v_question_ledger ledger ON ledger.workspace_id=q.workspace_id AND ledger.id::text=q.id::text
     WHERE q.workspace_id=$1 AND q.id::text=ANY($2::text[])`,
            [req.ws, questionIds],
          )
        ).rows
      : [];
    // 会议信号没有自己的密级：与会议问题同一条规则，继承来源会议的密级。
    const signalIds = ids('meeting_signal');
    const signals: { id: string; kind: string; confidentiality: string | null; parents: string[] }[] = [];
    const byType = new Map<string, string[]>();
    for (const id of signalIds) {
      const type = p.nodeByKey.get(sourceKey({ kind: 'meeting_signal', id }))?.signalType;
      if (type) byType.set(type, [...(byType.get(type) ?? []), id]);
    }
    for (const [type, typedIds] of byType) {
      if (!isSignalType(type)) continue;
      const source = SIGNAL_SOURCE[type];
      signals.push(
        ...(await db.query(
          `SELECT x.id::text,'meeting_signal' AS kind,
     (ARRAY(SELECT a.confidentiality FROM assets a WHERE a.workspace_id=$1 AND a.id::text=x.${source.meeting}::text))[1] AS confidentiality,
     ARRAY(SELECT a.confidentiality FROM assets a WHERE a.workspace_id=$1 AND a.id::text=x.${source.meeting}::text) AS parents
     FROM ${source.table} x WHERE x.id::text=ANY($2::text[])${source.lifecycle ? " AND x.node_status='active'" : ''}`,
          [req.ws, typedIds],
        )).rows,
      );
    }
    const records = new Map(
      [...assetRows.rows, ...questions, ...signals].map((r) => [sourceKey({ kind: r.kind, id: r.id }), r]),
    );
    const evidence = [],
      items: { id: string; confidentiality: ConfidentialityLevel }[] = [];
    for (const [k, s] of selected) {
      const n = p.nodeByKey.get(k),
        r = records.get(k);
      if (!n || !r || !levels.has(r.confidentiality) || (r.parents ?? []).some((v: string) => !levels.has(v)))
        return;
      const confidentiality = highestConfidentialityOf(
        [r.confidentiality, ...(r.parents ?? [])].map((v) => ({ id: s.id, confidentiality: v })),
      ).level;
      items.push({ id: s.kind + ':' + s.id, confidentiality });
      const points = Array.isArray(r.points)
        ? r.points.slice(0, 3).map((v: { unit: string; index: number; text: string }) => ({
            unit: v.unit,
            index: v.index,
            text: v.text.slice(0, 400),
          }))
        : [];
      evidence.push({
        ref: evidence.length + 1,
        kind: s.kind,
        title: n.title.slice(0, 500),
        at: n.at,
        points,
        summary: typeof r.summary === 'string' ? r.summary.slice(0, 800) : '',
      });
    }
    const prompt = JSON.stringify({ evidence });
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          'infographic-v1',
          req.ws,
          req.lineKey,
          req.scopeId,
          req.source ?? null,
          destination,
          items,
          instructions,
          prompt,
        ]),
      )
      .digest('hex');
    const config = (
      await db.query(
        "SELECT settings->'contentLibraryModelJobs'->'infographic' AS policy FROM workspaces WHERE id=$1",
        [req.ws],
      )
    ).rows[0].policy;
    return {
      items,
      prompt,
      revision,
      enabled:
        config?.enabled === true &&
        Number.isInteger(config.dailyLimit) &&
        config.dailyLimit >= 0 &&
        config.dailyLimit <= 2147483647,
    };
  });
}
export async function generateInfographic(
  req: Request,
  renderer?: InfographicRenderer,
  remoteWorker?: RemoteInfographicWorkerTarget,
) {
  const destination = renderer?.destination ?? remoteWorker?.destination ?? '';
  const basis = await snapshot(req, destination);
  if (!basis) return;
  if (!basis.enabled) return { status: 'disabled' as const, modelCalls: 0 };
  if (!renderer && !remoteWorker) return { status: 'unconfigured' as const, modelCalls: 0 };
  const gate = await withWorkspaceTx(req.ws, async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    const decision = await evaluateSingleUseEgress(
      db,
      {
        workspaceId: req.ws,
        channel: 'infographic',
        destination,
        items: basis.items,
        payloadSummary: basis.revision,
        actorId: req.actor,
      },
      req.confirmation,
      req.sessionActor,
    );
    if (!decision.auditId) throw Error('出图审计未落账');
    return decision;
  });
  if (!gate.allowed && !gate.requiresHumanConfirmation)
    return { status: 'changed' as const, modelCalls: 0, gate };
  if (!gate.allowed)
    return { status: 'blocked' as const, modelCalls: 0, gate, destination };
  const revision = basis.revision;
  async function stillAuthorized() {
    const latest = await snapshot(req, destination);
    return latest?.enabled === true && latest.revision === revision;
  }

  // 无本地出图凭证时，将已过商密门禁的快照入队给远程 Worker（如 laptop-worker）执行 Bella Seedream
  if (!renderer && remoteWorker) {
    if (!(await stillAuthorized())) return { status: 'changed' as const, gate, modelCalls: 0 };
    const queued = await enqueueRemoteInfographicJob({
      workspaceId: req.ws,
      lineKey: req.lineKey,
      actorId: req.actor,
      revision: basis.revision,
      system: instructions,
      prompt: basis.prompt,
      target: remoteWorker,
    });
    if (queued.status === 'cached') {
      return { status: 'cached' as const, gate, modelCalls: 0, destination: queued.destination, image: queued.image };
    }
    if (queued.status === 'in_flight') {
      return {
        status: 'in_flight' as const,
        gate,
        modelCalls: 0,
        jobId: queued.jobId,
        workerId: queued.workerId,
        destination: queued.destination,
      };
    }
    return { status: queued.status, gate, modelCalls: 0, destination };
  }

  let changed = false,
    modelCalls = 0;
  const localRenderer = renderer!;
  const result = await runContentModelJob(
    {
      workspaceId: req.ws,
      job: 'infographic',
      revision: basis.revision,
      system: instructions,
      prompt: basis.prompt,
    },
    {
      provider: {
        complete: async () => {
          throw Error('Infographic requires a system prompt');
        },
        completeWithSystem: async (system, prompt) => {
          if (!(await stillAuthorized())) {
            changed = true;
            throw Error('所选证据已变化');
          }
          modelCalls++;
          return JSON.stringify(await localRenderer.render(system, prompt));
        },
      },
      validate: (raw) => {
        readRaster(JSON.parse(raw));
      },
    },
  );
  if (changed || !(await stillAuthorized())) return { status: 'changed' as const, gate, modelCalls };
  return {
    status: result.status,
    gate,
    modelCalls,
    ...('output' in result ? { image: readRaster(JSON.parse(result.output)) } : {}),
  };
}
