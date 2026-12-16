import { createFeedPoller, financeChannels } from './financeFeeds.js';
import { supplementNews } from './newsIntake.js';
import { loadConcerns } from './concerns.js';
import type { PoolClient } from 'pg';
import { getWebSearchService } from '../../services/webSearch.js';
import {
  claimRun,
  dueIssues,
  finish,
  freeze,
  getProduct,
  owned,
  saveEvidence,
  type Artifact,
  type Run,
  type Tx,
} from './store.js';
import { compose, generate, type ResearchModel } from './composition.js';
import { render } from './render.js';
import { fail, cutoffInstant } from './contracts.js';
import { readWorkspaceSources } from '../../agents/workspaceResearchSources.js';
import { isPrimaryHost, searchChannel, verifiedResearchSearch } from './publicSearch.js';
import { auditTopics } from './internalIndex.js';
import { runTopicPipeline } from './topicPipeline.js';

export async function collect(ws: string, r: Run, tx: Tx): Promise<string[]> {
  const gaps: string[] = [];
  if (r.product === 'learning' && !r.input.publicBenchmark) {
    const terms = [r.input.config.scope, ...r.input.config.channels, r.input.topic?.title ?? ''];
    try {
      await tx(ws, async (db) => {
        await owned(db, r);
        const local = await readWorkspaceSources(
          db,
          ws,
          terms,
          cutoffInstant(r.issue_date, r.input.config.cutoff, r.input.config.timezone),
        );
        const ids: string[] = [];
        for (const asset of local)
          ids.push(
            await saveEvidence(db, ws, {
              entry: {
                title: asset.title,
                // PG left() 按 codepoint 截断，JS/zod 按 UTF-16 code unit 计数——含代理对（emoji）时
                // 4000 codepoint 可达 4001+ code unit，被 intake max(4000) 拒 → 本地语料整段失败。此处再截一次。
                quote: asset.content.slice(0, 4000),
                locator: '工作区文档正文节选',
                origin: 'asset:' + asset.id,
                observedAt: asset.source_date.toISOString(),
                channel: '',
                confidentiality: asset.confidentiality,
                verification: 'single',
                figure: '',
                basis: '',
              },
            }),
          );
        await db.query(
          "UPDATE research_runs SET input=jsonb_set(input,'{localEvidenceIds}',$3::jsonb) WHERE workspace_id=$1 AND id=$2",
          [ws, r.id, JSON.stringify(ids)],
        );
        if (!local.length) gaps.push('工作区知识库暂无匹配材料');
      });
    } catch {
      gaps.push('工作区知识库检索未完成');
    }
  }
  const extra = financeChannels(r.kind, r.input.config.financeFeeds);
  for (const channel of new Set([...r.input.config.channels, ...extra])) {
    if (r.kind !== 'study' && channel.trim() === '当日农历 节日') continue;
    const fetchHits = (query: string) =>
      searchChannel(tx, ws, query, () =>
        verifiedResearchSearch(getWebSearchService(), query),
      );
    let hits: Awaited<ReturnType<typeof searchChannel>>;
    try {
      hits = await fetchHits(channel);
    } catch {
      try {
        // 借鉴 vm46 研究漏斗：检索失败换角度重搜，不原样重发同一查询。
        if (r.input.publicBenchmark) throw new Error('只允许已确认的检索词');
        hits = await fetchHits(channel + ' 政策 影响 分析');
      } catch {
        gaps.push(channel + ' · 检索未完成');
        continue;
      }
    }
    try {
      if (r.kind !== 'study') {
        const days = r.kind === 'topics' ? Math.max(30, r.input.config.lookbackDays) : r.input.config.lookbackDays;
        hits = await supplementNews(hits, r.input.cutoff, days, async () => {
          const since = new Date(Date.parse(r.input.cutoff) - 86400000)
            .toLocaleDateString('sv-SE', { timeZone: r.input.config.timezone });
          try {
            return await verifiedResearchSearch(getWebSearchService(), channel + ' ' + since + ' 最新公告 新闻', undefined, 'day');
          } catch {
            gaps.push(channel + ' · 近一天补查失败');
            return [];
          }
        });
      }
      let found = 0;
      for (const hit of hits) {
        try {
          const at = hit.publishedAt ? new Date(hit.publishedAt) : null;
          if (!at || !Number.isFinite(at.getTime()) || at.getTime() > Date.parse(r.input.cutoff)) continue;
          const title = (hit.title ?? '').trim().slice(0, 4000);
          const content = (hit.content || hit.snippet || '').trim();
          if (!title || !content || !/^https?:\/\//.test(hit.url)) continue;
          const host = new URL(hit.url).hostname;
          const direct = Boolean(hit.content) && isPrimaryHost(host, r.input.config.primaryDomains ?? []);
          await tx(ws, async (db) => {
            await owned(db, r);
            await saveEvidence(db, ws, {
              publication: {
                url: hit.url,
                publisher: (hit.source || host).trim() || host,
                publishedAt: at.toISOString(),
                content: content.slice(0, 200000),
              },
              entry: {
                title,
                quote: content.slice(0, 4000),
                locator: hit.content ? '检索返回正文' : '检索摘要',
                figure: '',
                basis: '',
                verification: direct ? 'single' : 'pending',
                confidentiality: 'public',
                channel,
                origin: hit.url,
                observedAt: at.toISOString(),
              },
            });
          });
          found++;
        } catch (e) {
          if ((e as { statusCode?: number })?.statusCode === 409) throw e;
        }
      }
      if (!found) gaps.push(channel + ' · 缺少可核日期和正文的条目');
    } catch (e) {
      if ((e as { statusCode?: number })?.statusCode === 409) throw e;
      gaps.push(channel + ' · 检索未完成');
    }
  }
  return gaps;
}
export interface WorkerDeps {
  tx: Tx;
  model?: ResearchModel;
  collect?: (ws: string, r: Run, tx: Tx) => Promise<string[]>;
  topicPipeline?: typeof runTopicPipeline;
  render?: (r: Run, result: Record<string, any>, annex?: boolean) => Promise<Artifact[]>;
}
async function prepareReport(ws: string, run: Run, deps: WorkerDeps) {
  // A reclaimed lease or manual retry can reuse a fully reviewed issue, even with no citations.
  if (run.kind !== 'study' && run.result.renderPending) {
    return { frozen: run, result: run.result.renderPending as Run['result'] };
  }
  const alreadyFrozen =
    run.input.evidence?.length &&
    (run.kind !== 'study' || run.step !== 'draft' || run.result.studyEvidenceFrozen);
  const gaps = alreadyFrozen ? [] : await (deps.collect ?? collect)(ws, run, deps.tx);
  // 独立只读事务，旧库缺少会议视图时仍能生成外部观察。
  const concerns = !alreadyFrozen && run.kind === 'topics' && run.input.config.internalDiscovery !== false
    ? await deps.tx(ws, db => loadConcerns(db, ws, run.input.cutoff)).catch(() => {
        gaps.push('工作区内部议题读取未完成');
        return [];
      })
    : undefined;
  const frozen = await deps.tx(ws, (db) => freeze(db, run, gaps, concerns));
  // 选题走流水线：立候选 → 逐题补搜落库 → 逐题独立评审（对齐 vm46），daily/study 仍走一次性 compose。
  const base: Record<string, any> =
    frozen.kind === 'topics'
      ? await (deps.topicPipeline ?? runTopicPipeline)(frozen, {
          model: deps.model ?? generate,
          ws,
          tx: deps.tx,
          gather: (query: string, opts?: { dateRange?: 'week' | 'month' }) =>
            searchChannel(deps.tx, ws, query, () =>
              verifiedResearchSearch(getWebSearchService(), query, undefined, opts?.dateRange),
            ),
        })
      : await compose(frozen, deps.model ?? generate);
  // 已有逐题引文核算的结果沿用检索快照，旧格式才回查索引。
  const result: Record<string, any> =
    frozen.kind === 'topics'
      ? await deps.tx(ws, (db) => auditTopics(db, ws, frozen, base))
      : base;
  if (frozen.kind !== 'study') {
    // Supplementary citations and verdicts must survive together. Only finish() publishes them.
    await deps.tx(ws, async db => {
      await owned(db, frozen);
      await db.query(
        'UPDATE research_runs SET input=$3,result=$4 WHERE workspace_id=$1 AND id=$2',
        [ws, frozen.id, frozen.input, { renderPending: result }],
      );
    });
  }
  return { frozen, result };
}

export async function processNext(ws: string, deps: WorkerDeps, kind?: Run['kind']) {
  const run = await deps.tx(ws, (db) => claimRun(db, ws, kind));
  if (!run) return null;
  const heartbeat = setInterval(() => {
    void deps
      .tx(ws, (db) =>
        db.query(
          "UPDATE research_runs SET lease_until=now()+interval '5 minutes' WHERE workspace_id=$1 AND id=$2 AND state='running' AND claim=$3",
          [ws, run.id, run.claim],
        ),
      )
      .catch(() => {});
  }, 60000);
  heartbeat.unref();
  try {
    const { frozen, result } = await prepareReport(ws, run, deps);
    const pendingCard = frozen.kind === 'study' && frozen.step === 'card';
    const needsAnnex = frozen.kind === 'study' && frozen.step === 'draft' && frozen.input.config.fullPackage;
    const artifacts: Artifact[] = [];
    if (!pendingCard) {
      const renderReport = deps.render ?? render;
      artifacts.push(...(await renderReport(frozen, result, frozen.step === 'annex')));
    }
    const state = pendingCard
      ? 'awaiting_card'
      : needsAnnex
        ? 'queued'
        : frozen.kind === 'study'
          ? 'awaiting_final'
          : 'ready';
    await deps.tx(ws, async (db) => {
      if (!(await getProduct(db, ws, frozen.product)).config.enabled) fail(409, '执行期间产品已停用');
      await finish(db, frozen, state, result, artifacts, needsAnnex ? 'annex' : frozen.step);
    });
    return { id: run.id, state };
  } catch (e) {
    const message = e instanceof Error ? e.message : '研究任务失败';
    await deps.tx(ws, async (db) => {
      const params = [ws, run.id, run.claim, message.slice(0, 2000)];
      const changed = await db.query(
        "UPDATE research_runs SET state='failed',error=$4,claim=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND claim=$3",
        params,
      );
      if (changed.rowCount)
        await db.query(
          "UPDATE research_attempts SET state='failed',error=$4,finished_at=now() WHERE workspace_id=$1 AND run_id=$2 AND claim=$3",
          params,
        );
    });
    return { id: run.id, state: 'failed', error: message };
  } finally {
    clearInterval(heartbeat);
  }
}
export async function retry(db: PoolClient, ws: string, id: string, refreshEvidence = false) {
  // A failed run retains its locked inputs. An empty snapshot must be rebuilt after evidence arrives.
  const r = await db.query(
    `UPDATE research_runs r SET state='queued',error=NULL,
    result=CASE WHEN $3 AND kind IN ('topics','daily') THEN result-'renderPending' ELSE result END,
    input=CASE WHEN NOT $3 AND result ? 'renderPending' THEN input
      WHEN ($3 AND step<>'annex') OR jsonb_array_length(coalesce(input->'evidence','[]'::jsonb))=0 THEN input-'evidence' ELSE input END
    WHERE workspace_id=$1 AND id=$2 AND state='failed' AND EXISTS
    (SELECT 1 FROM research_products p WHERE p.workspace_id=r.workspace_id AND p.product=r.product AND (p.config->>'enabled')::boolean)
    RETURNING id`,
    [ws, id, refreshEvidence],
  );
  if (!r.rowCount) fail(409, '仅可重试已启用产品的失败任务');
}
export function startResearchWorker(
  deps: WorkerDeps,
  workspaces: () => Promise<string[]>,
) {
  let active = false,
    stopped = false;
  const pollFeeds = createFeedPoller();
  const running = new Map<string, Promise<unknown>>();
  function start(key: string, work: () => Promise<unknown>) {
    if (stopped || running.has(key)) return;
    running.set(
      key,
      work()
        .catch((e) => console.error('[研究产品]', key, e instanceof Error ? e.message : 'unknown'))
        .finally(() => running.delete(key)),
    );
  }
  async function tick() {
    if (active || stopped) return;
    active = true;
    try {
      const ids = await workspaces();
      for (const ws of ids) {
        if (stopped) break;
        try {
          start(ws + '/feeds', () => pollFeeds(deps.tx, ws, new Date()));
          await deps.tx(ws, (db) => dueIssues(db, ws, new Date()));
          for (const kind of ['topics', 'daily', 'study'] as const)
            start(ws + '/' + kind, () => processNext(ws, deps, kind));
        } catch (e) {
          console.error('[研究产品] 工作区运行失败', ws, e instanceof Error ? e.message : 'unknown');
        }
      }
    } catch (e) {
      console.error('[研究产品] 调度失败', e instanceof Error ? e.message : 'unknown');
    } finally {
      active = false;
    }
  }
  const timer = setInterval(() => void tick(), 30000);
  timer.unref();
  void tick();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await Promise.allSettled(running.values());
  };
}
