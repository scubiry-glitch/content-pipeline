import type { FastifyInstance } from 'fastify';
import type { ScopeKind, AxisName } from '../types.js';
import { authenticate } from '../../../middleware/auth.js';
import { UUID_RE, requireSessionWorkspace, type MeetingNotesRouteCtx } from './context.js';
import { meetingsForVersion } from '../runs/versionScope.js';

export function registerVersionsRoutes(fastify: FastifyInstance, { engine }: MeetingNotesRouteCtx) {
  /**
   * POST /versions —— 主动写入一份 axis 快照到 mn_axis_versions（"临时版本/备份"）
   *
   * 主要用途：AxisRegeneratePanel 在弹出危险确认弹窗时，先调本路由把当前 scope×axis 数据
   * 快照成 vN，让用户在勾选确认+输入"重算"+点继续之前能看到具体版本号。
   *
   * 与 runEngine 的 post-run 快照独立共存：那个是 LLM 跑完后写，
   * 本路由是 LLM 跑之前手动写。两者都通过 mn_runs FK 锚定 — 本路由插一行
   * triggered_by='manual' + metadata.kind='manual_snapshot' 的占位 run。
   */
  fastify.post('/versions', { preHandler: authenticate }, async (request, reply) => {
    const workspaceId = requireSessionWorkspace(request, reply);
    if (!workspaceId) return;
    const body = request.body as {
      scopeKind?: string;
      scopeId?: string | null;
      axis?: string;
      label?: string;
    };

    // 1. 校验
    const allowedScopeKinds = new Set(['library', 'project', 'client', 'topic', 'meeting']);
    const allowedAxes = new Set(['people', 'projects', 'knowledge', 'meta', 'longitudinal', 'all']);
    if (!body?.scopeKind || !allowedScopeKinds.has(body.scopeKind)) {
      reply.status(400);
      return { error: 'Bad Request', message: `invalid scopeKind: ${body?.scopeKind}` };
    }
    if (!body?.axis || !allowedAxes.has(body.axis)) {
      reply.status(400);
      return { error: 'Bad Request', message: `invalid axis: ${body?.axis}` };
    }
    const scopeKind = body.scopeKind as 'library' | 'project' | 'client' | 'topic' | 'meeting';
    const axis = body.axis as 'people' | 'projects' | 'knowledge' | 'meta' | 'longitudinal' | 'all';

    // scopeId: library 时为 null；其它 kind 必填，slug 仅在当前工作区解析
    let scopeId: string | null = null;
    if (scopeKind === 'library') {
      scopeId = null;
    } else if (scopeKind === 'meeting') {
      if (!body.scopeId) { reply.status(400); return { error: 'Bad Request', message: 'scopeId required for kind=meeting' }; }
      scopeId = body.scopeId; // assets.id 是 varchar，直接用
    } else {
      if (!body.scopeId) { reply.status(400); return { error: 'Bad Request', message: `scopeId required for kind=${scopeKind}` }; }
      const scope = await engine.deps.db.query(
        `SELECT id FROM mn_scopes WHERE workspace_id = $1 AND kind = $2 AND (id::text = $3 OR slug = $3)
         ORDER BY (id::text = $3) DESC LIMIT 1`, [workspaceId, scopeKind, body.scopeId]);
      if (!scope.rows.length) return reply.code(404).send({ error: 'Not Found' });
      scopeId = scope.rows[0].id;
    }

    const meetingIds = await meetingsForVersion(engine.deps.db, workspaceId, { kind: scopeKind, id: scopeId });
    if (scopeKind === 'meeting' && !meetingIds.length) return reply.code(404).send({ error: 'Not Found' });

    // 3. 聚合 axis 数据 —— 形状必须是 { [axis]: { [subDim]: [...] } } 才能让
    //    versionStore.computeDiff 的 flatten正确比对
    const axisesToCapture = axis === 'all'
      ? ['people', 'projects', 'knowledge', 'meta'] as const
      : [axis] as const;

    // P3 snapshot v1：数组项加 __meeting_id 让 restore 知道每条 row 该写回哪场会议
    const captureOne = (axisName: string, perMeetingAxes: Array<Record<string, any>>) => {
      const axisBlocks = perMeetingAxes.map((m) => m?.[axisName] ?? {});
      if (axisBlocks.length === 0) return {};
      // 收集所有 subDim key 的并集
      const subDimKeys = new Set<string>();
      for (const b of axisBlocks) for (const k of Object.keys(b)) subDimKeys.add(k);
      const out: Record<string, any> = {};
      for (const key of subDimKeys) {
        const samples = axisBlocks.map((b) => b[key]).filter((v) => v !== undefined && v !== null);
        if (samples.length === 0) { out[key] = []; continue; }
        // 数组型 subDim（commitments, decisions, ...）：concat 所有 meeting；每条 row 加 __meeting_id
        if (Array.isArray(samples[0])) {
          const tagged: any[] = [];
          axisBlocks.forEach((b, i) => {
            const arr = b[key];
            if (Array.isArray(arr)) {
              for (const item of arr) tagged.push({ __meeting_id: meetingIds[i], ...item });
            }
          });
          out[key] = tagged;
        } else {
          // 单例对象（evidence_grades / decision_quality / meeting_necessity / affect_curve）
          // → 多 meeting 时按 meeting_id 索引保留
          if (axisBlocks.length === 1) {
            out[key] = samples[0];
          } else {
            const map: Record<string, any> = {};
            axisBlocks.forEach((b, i) => { if (b[key] !== undefined && b[key] !== null) map[meetingIds[i]] = b[key]; });
            out[key] = map;
          }
        }
      }
      return out;
    };

    let capturedData: Record<string, any> = {};
    let captureFailed: { meetingId: string; message: string } | null = null;
    try {
      const perMeeting: Array<Record<string, any>> = [];
      for (const mid of meetingIds) {
        try {
          perMeeting.push(await engine.getMeetingAxes(mid));
        } catch (e) {
          captureFailed = { meetingId: mid, message: (e as Error).message };
          throw e;
        }
      }
      for (const a of axisesToCapture) {
        capturedData[a] = captureOne(a, perMeeting);
      }
      // P3 snapshot v1：附 _meta 让 restore 路由识别格式 + 拿到原始 meeting list
      capturedData._meta = {
        snapshotVersion: 1,
        meetingIds,
        scopeKind,
        scopeId,
        axis,
        capturedAt: new Date().toISOString(),
      };
    } catch (e) {
      request.log.error({ scopeKind, scopeId, axis, captureFailed }, 'snapshot capture failed');
      reply.status(500);
      const failedDetail = captureFailed
        ? ` (meeting ${captureFailed.meetingId.slice(0, 8)}: ${(captureFailed as { message: string }).message})`
        : '';
      return {
        error: 'Internal Server Error',
        message: `snapshot capture failed${failedDetail}`,
      };
    }

    // 4. library × all 大尺寸警告
    let warning: string | undefined;
    const sizeBytes = Buffer.byteLength(JSON.stringify(capturedData), 'utf8');
    if (scopeKind === 'library' && axis === 'all' && sizeBytes > 5 * 1024 * 1024) {
      warning = `snapshot ~${(sizeBytes / 1024 / 1024).toFixed(1)} MB across ${meetingIds.length} meetings, consider narrowing scope`;
    } else if (sizeBytes > 5 * 1024 * 1024) {
      warning = `snapshot ~${(sizeBytes / 1024 / 1024).toFixed(1)} MB`;
    }

    // 5. 写占位 mn_runs（满足 mn_axis_versions.run_id NOT NULL FK）
    let runId: string;
    try {
      const r = await engine.deps.db.query(
        `INSERT INTO mn_runs (scope_kind, scope_id, axis, state, triggered_by, started_at, finished_at, metadata, workspace_id)
           VALUES ($1, $2, $3, 'succeeded', 'manual', NOW(), NOW(), $4::jsonb, $5)
           RETURNING id`,
        [
          scopeKind,
          scopeKind === 'library' || scopeKind === 'meeting' ? null : scopeId, // mn_runs.scope_id 是 UUID，meeting 的 assets.id 不一定符合 → 保留在 metadata
          axis,
          JSON.stringify({
            kind: 'manual_snapshot',
            snapshotOnly: true,
            meetingCount: meetingIds.length,
            meetingScopeId: scopeKind === 'meeting' ? scopeId : null,
            labelHint: body.label ?? null,
          }),
          workspaceId,
        ],
      );
      runId = r.rows[0].id as string;
    } catch (e) {
      request.log.error({ err: e }, 'placeholder mn_runs insert failed');
      reply.status(500);
      return { error: 'Internal Server Error', message: 'snapshot run-anchor insert failed' };
    }

    // 6. 调 versionStore.snapshot 写入（已自动算 vN + diff_vs_prev）
    try {
      const result = await engine.versionStore.snapshot({
        workspaceId, runId,
        scopeKind,
        // mn_axis_versions.scope_id 是 UUID；对 scopeKind='meeting'（assets.id 可能不是 uuid）
        // 写 null，把真实 meetingId 留在 metadata（已存在 mn_runs.metadata.meetingScopeId）。
        // project/client/topic 的 scopeId 已是 UUID，直接传。
        scopeId: scopeKind === 'library' || scopeKind === 'meeting' ? null : (scopeId as string),
        axis,
        data: capturedData,
      });
      return {
        versionId: result.id,
        versionLabel: result.versionLabel,
        prevVersionId: result.prevVersionId,
        diff: result.diff,
        runId,
        sizeBytes,
        meetingCount: meetingIds.length,
        warning,
      };
    } catch (e) {
      request.log.error({ err: e, runId }, 'versionStore.snapshot failed');
      // 占位 run 已写但 version 未写入 → run 是孤儿，可接受（无 FK 反向影响）
      reply.status(500);
      return { error: 'Internal Server Error', message: '快照保存失败，请稍后重试。' };
    }
  });

  fastify.get('/versions/:scopeKind/:axis', { preHandler: authenticate }, async (request, reply) => {
    const workspaceId = requireSessionWorkspace(request, reply);
    if (!workspaceId) return;
    const { scopeKind, axis } = request.params as { scopeKind: ScopeKind; axis: AxisName };
    if (!['meeting','project','client','topic','library'].includes(scopeKind) ||
        !['people','projects','knowledge','meta','longitudinal','tension','all'].includes(axis)) {
      return reply.code(400).send({ error: '无效的会议范围或分析维度。' });
    }
    const q = request.query as { scopeId?: string; limit?: string };
    return {
      items: await engine.listAxisVersions(
        workspaceId,
        { kind: scopeKind, id: q.scopeId },
        axis,
      ),
    };
  });

  fastify.get('/versions/:id/diff', { preHandler: authenticate }, async (request, reply) => {
    const workspaceId = requireSessionWorkspace(request, reply);
    if (!workspaceId) return;
    const { id } = request.params as { id: string };
    const q = request.query as { vs?: string };
    if (!UUID_RE.test(id) || typeof q.vs !== 'string' || !UUID_RE.test(q.vs)) {
      return reply.code(400).send({ error: 'Bad Request', message: '请指定两个有效版本。' });
    }
    try {
      const d = await engine.diffVersions(workspaceId, id, q.vs);
      if (!d) { reply.status(404); return { error: 'Not Found' }; }
      return d;
    } catch (e) {
      request.log.error({ id, vs: q.vs, err: e }, 'diffVersions failed');
      return reply.code(500).send({ error: '版本对比暂时不可用' });
    }
  });
}
