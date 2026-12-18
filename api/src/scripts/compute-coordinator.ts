// One Mini process per logical worker. This is not a web server or a second scheduler.
import { runtimeCommit } from '../kernel/operations/workerVersion.js';
import { join } from 'node:path';
import { renameSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { loadQualityRunner } from './qualityExchange.js';
import { coordinatorLoop, coordinatorPlan } from './computeCoordinator.js';
import { closePool, createPool, query } from '../db/connection.js';
import { withWorkspaceTx } from '../kernel/workspace/index.js';
import { registerAccountSlots } from '../kernel/operations/accountSlots.js';
import { readBellaMaster } from '../kernel/operations/bellaVault.js';
import { createDispatch } from '../kernel/operations/dispatch.js';
import { channelFor, createCourier } from '../kernel/operations/computeExchange.js';
import { schedulePump, sshTransport } from '../kernel/operations/exchangeRuntime.js';
import { bindExchangeTarget } from '../modules/run-routing/index.js';
import { modelSlotSettings } from '../config/modelSlots.js';
import { getLLMRouter } from '../providers/index.js';
import { registerMeetingExchange, exchangeReady } from '../providers/meetingExchange.js';
import { RunQueue } from '../modules/meeting-notes/runs/runQueue.js';
import { createMeetingNotesEngine, createLocalAssetsAiAdapter } from '../modules/meeting-notes/index.js';
import { createPipelineDBAdapter, createPipelineDeps, createMeetingNotesEventBus } from '../modules/meeting-notes/adapters/pipeline.js';
import { initMeetingNotesEngineSingleton } from '../modules/meeting-notes/singleton.js';
import { startContentExchangeWorker } from '../modules/content-library/index.js';
import { artApproved } from '../modules/content-library/moments/art.js';
import { enrichmentAuthorized, exchangeEnrichmentWriter } from '../modules/content-library/sources/archive/publicDispatch.js';

async function main() {
  process.umask(0o077);
  const env = process.env;
  const {target,kinds,meeting,content,capacity} = coordinatorPlan(env);
  const root = env.EXCHANGE_STATE!;
  const channel = channelFor(target,readBellaMaster(join(root,'channel.key')));
  const courier = createCourier(channel,sshTransport(target,'mini',env.EXCHANGE_SSH_IDENTITY),join(root,'received'));
  let retiring = false;
  const connected = () => kinds.every(k => courier.online(k));
  const online = () => !retiring && connected();
  bindExchangeTarget(target,() => meeting && connected());
  if (env.MN_BELLA_KEY_FILE && readBellaMaster(env.MN_BELLA_KEY_FILE).equals(readBellaMaster(join(root,'channel.key')))) {
    throw Error('channel key must be independent');
  }
  if (meeting) {
    const slots = modelSlotSettings(env);
    if (!slots?.vault || slots.account !== 'bella' || slots.limit !== 2) throw Error('account unavailable');
    registerAccountSlots(createPool(),slots.account,slots.limit,slots.vault);
    registerMeetingExchange({
      worker:target,
      request: ({workspaceId,worker,payload,beforeSend}) => courier.request('meeting',{workspaceId,worker,payload},false,beforeSend),
    });
    if (!exchangeReady(target) || getLLMRouter().getAvailableProviders().join(',') !== 'claude-cli') throw Error('meeting unavailable');
  }
  const remoteCompute = courier.request;
  if (content && kinds.includes('art') && !artApproved(content,remoteCompute)) throw Error('art unavailable');
  if (content && kinds.includes('enrich') &&
      !enrichmentAuthorized(content,exchangeEnrichmentWriter(content,remoteCompute))) throw Error('enrich unavailable');
  const qualityRunner = await loadQualityRunner(target,meeting && env.EXCHANGE_ARCHIVE_QUALITY === 'true');
  const ready = await query("SELECT to_regclass('dispatch_workers') IS NOT NULL AND to_regclass('dispatch_tasks') IS NOT NULL AS ready");
  if (!ready.rows[0]?.ready) throw Error('database unavailable');
  if (process.argv.includes('--check')) {
    process.stdout.write(JSON.stringify({target,kinds,capacity,ready:true,commit:runtimeCommit()})+'\n');
    await closePool();
    return;
  }
  const db = createPipelineDBAdapter(query,withWorkspaceTx);
  // Only staged single-meeting calls have a model approval. The coordinator never calls experts.
  const engine = meeting ? createMeetingNotesEngine(createPipelineDeps({
    db, eventBus:createMeetingNotesEventBus(), assetsAi:createLocalAssetsAiAdapter(db),
    experts:{ invoke:async () => { throw Error('experts disabled'); } },
    expertApplication:{ resolveForMeetingKind:() => null, shouldSkipExpertAnalysis:() => true },
  }), {runConcurrency:capacity}) : undefined;
  if (engine) initMeetingNotesEngineSingleton(engine);
  const queue = engine?.runEngine.dispatchSlots ?? new RunQueue(capacity);
  const dispatch = createDispatch({
    worker:target, machine:target === 'laptop-worker' ? 'YimengdeMacBook-Pro-2.local' : 'volcano-beijing',
    peerCommit:courier.peerCommit, online:connected, query, tx:withWorkspaceTx, slots:queue,
    features:meeting ? ['meeting'] : [],
  });
  if (engine) engine.runEngine.dispatchInstance = dispatch.instance;
  const tasks = content ? startContentExchangeWorker({
    query,withWorkspaceTx,env:content,dispatch,remoteCompute,online,
  }) : undefined;
  const quality = qualityRunner?.({pool:createPool(),instance:dispatch.instance,online,queue,stopFile:join(root,'pause-quality')});
  let nextReview = 0;
  let qualityError = false;
  const poll = coordinatorLoop(online,async () => {
    const r = await query("SELECT 1 FROM dispatch_workers WHERE worker=$1 AND instance=$2 AND NOT paused AND heartbeat>now()-interval '90 seconds' LIMIT 1",
      [target,dispatch.instance]);
    return !!r.rows.length;
  },async () => {
    if (engine && queue.stats().pending < capacity) await engine.runEngine.recoverQueuedRuns();
    if (quality && online() && Date.now() >= nextReview) {
      nextReview = Date.now() + 60_000;
      void quality.tick().then(() => {qualityError=false;},() => {qualityError=true;});
    }
  });
  let previous = false;
  let warmed = false;
  let failures = 0;
  const file = join(root,'status.json');
  const stopPump = schedulePump(courier,ok => {
    failures = ok ? 0 : failures+1;
    const live = online();
    const state = {target,kinds,at:Date.now(),online:live,commit:runtimeCommit(),peerCommit:courier.peerCommit(),failures,qualityEnabled:!!quality,qualityError,exchangeBusy:courier.busy(),...queue.stats()};
    writeFileSync(file+'.tmp',JSON.stringify(state));
    renameSync(file+'.tmp',file);
    if (live && !previous) void dispatch.tick().then(() => {
      if (!warmed) { warmed = true; void tasks?.runNow(); }
    });
    previous = live;
  });
  const timer = setInterval(() => { void poll().catch(() => {}); },10_000);
  const shutdown = async () => {
    if (retiring) return;
    retiring = true;
    clearInterval(timer);
    await quality?.stop();
    await tasks?.stop();
    while (queue.stats().running || queue.stats().pending || courier.pending()) await wait(1000);
    if (courier.busy()) await courier.tick().catch(() => {});
    await dispatch.stop();
    stopPump();
    await closePool();
    process.exit(0);
  };
  process.once('SIGTERM',shutdown);
  process.once('SIGINT',shutdown);
}
main().catch(() => { process.stderr.write('Coordinator preflight failed\n'); process.exit(1); });
