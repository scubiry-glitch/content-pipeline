import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { readContentModelJobOutput, runContentModelJob } from '../model/jobs.js';
import { loadRoutingInputs } from '../storylines/routingInputs.js';
import type { LLMAdapter } from '../types.js';
import {
  discussionEvidence,
  discussionView,
  matchRelatedDocuments,
  parseDiscussionOutput,
  prepareDiscussionJob,
  type DiscussionInput,
} from './evidenceAnalysis.js';
type Request = { workspaceId: string; scopeId: string | null; id: string };
type Mode = 'read' | 'generate' | 'scheduled';

async function snapshot(
  { workspaceId: ws, scopeId, id }: Request,
  mode: Mode,
  provider?: LLMAdapter,
  includeDocuments = false,
) {
  return withWorkspaceTx(ws, async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (
      scopeId &&
      !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2', [ws, scopeId])).rows.length
    )
      return;
    const { candidates } = await loadRoutingInputs(db, ws, scopeId, ['discussion'], id);
    const node = candidates[0];
    if (!node || (mode === 'scheduled' && !node.pinned && node.signalTier !== 'high')) return;
    const {
      rows: [row],
    } = await db.query(
      "SELECT metadata->'discussion' AS discussion, metadata->'enrichment' AS enrichment FROM assets WHERE workspace_id=$1 AND id=$2 AND source_kind='discussion'",
      [ws, id],
    );
    const subjects = Array.isArray(row.discussion?.subjects)
      ? row.discussion.subjects.filter((v: unknown): v is string => typeof v === 'string' && !!v.trim())
      : [];
    const discussion: DiscussionInput = {
      id,
      title: node.title,
      subjects: [...new Set<string>([...node.subjects, ...subjects])].sort(),
      evidence: discussionEvidence(row.discussion, row.enrichment),
      score5: node.score5 !== undefined && node.score5 >= 0 && node.score5 <= 5 ? node.score5 : undefined,
    };
    const job = prepareDiscussionJob(ws, scopeId, discussion);
    let relatedDocuments: ReturnType<typeof matchRelatedDocuments> = [];
    if (includeDocuments) {
      const docs = await loadRoutingInputs(db, ws, scopeId, ['document']);
      relatedDocuments = matchRelatedDocuments(discussion, docs.candidates);
    }
    const cached =
      mode === 'read' && discussion.evidence.length
        ? await readContentModelJobOutput(db, job.input, provider)
        : undefined;
    return { discussion, job, relatedDocuments, cached };
  });
}
/** Model admission is outside the read transaction. Response construction uses the latest visible sources. */
export async function analyzeWorkspaceDiscussion(req: Request, mode: Mode, provider?: LLMAdapter, recordCalls?: (count: number) => void) {
  const first = await snapshot(req, mode, provider, mode === 'read');
  if (!first) return;
  if (mode === 'read')
    return discussionView(first, first.cached === undefined ? 'evidence' : 'cached', 0, first.cached);
  if (!first.discussion.evidence.length) {
    const current = mode === 'scheduled' ? first : await snapshot(req, mode, provider, true);
    return current && discussionView(current, 'empty', 0);
  }
  const result = await runContentModelJob(first.job.input, {
    provider,
    validate: (raw) => {
      parseDiscussionOutput(raw, first);
    },
  });
  recordCalls?.(result.calls);
  const current = await snapshot(req, mode, provider, mode !== 'scheduled');
  if (!current) return;
  if (current.job.input.revision !== first.job.input.revision)
    return discussionView(current, 'changed', result.calls);
  return discussionView(current, result.status, result.calls, 'output' in result ? result.output : undefined);
}
