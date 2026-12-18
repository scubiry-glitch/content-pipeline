import { AsyncLocalStorage } from 'node:async_hooks';
import { exchangeTarget, meetingApproval } from '../config/meetingExchange.js';
import { bellaPoolReady, withBellaExchangeSlot, type BellaExchangeLease } from '../kernel/operations/accountSlots.js';
import { archiveLatchSwitched, archivePolicyApplies, currentRunArchive } from '../lib/archiveBatch.js';
import { primary, fallback, meetingReceipt, type MeetingJob, type MeetingReceipt } from './meetingProtocol.js';

type Target = 'laptop-worker' | 'volcano-beijing';
export type MeetingRequest = {
  workspaceId: string; runId: string; worker: Target; payload: MeetingJob;
  beforeSend?: () => Promise<void>;
};
type Exchange = {
  worker: Target;
  request: (req: MeetingRequest) => Promise<unknown>;
};
type StagedRun = {
  workspaceId: string; runId: string; node: string;
  sources: () => string[];
  verify: (
    lease: BellaExchangeLease, payload: MeetingJob, approvedBy: string, phase: 'dispatch' | 'receipt',
    sources: string[], batch: string | null,
  ) => Promise<void>;
};
let exchange: Exchange | undefined;
const staged = new AsyncLocalStorage<StagedRun>();

export function registerMeetingExchange(config: Exchange) {
  if (exchange || !['laptop-worker', 'volcano-beijing'].includes(config.worker) || !meetingApproval(config.worker)) {
    throw Error('Meeting exchange registration denied');
  }
  exchange = config;
  return () => { if (exchange === config) exchange = undefined; };
}

export function usesMeetingExchange() {
  return !!exchangeTarget() || !!exchange || !!staged.getStore();
}

export function exchangeReady(worker: string) {
  return exchange?.worker === worker && !!meetingApproval(worker) && bellaPoolReady();
}

export function withMeetingExchangeRun<T>(run: StagedRun, invoke: () => Promise<T>) {
  if (!exchangeReady(run.node) || !run.workspaceId || run.runId !== currentRunArchive()?.runId) {
    throw Error('Meeting exchange context denied');
  }
  return staged.run(run, invoke);
}

export async function runMeetingModel(model: string, system: string, prompt: string) {
  const config = exchange;
  const ctx = staged.getStore();
  const archive = currentRunArchive();
  if (!config || !ctx || ctx.runId !== archive?.runId || !exchangeReady(ctx.node)) {
    throw Error('Meeting exchange context denied');
  }
  const { workspaceId, runId } = ctx;
  return withBellaExchangeSlot<MeetingReceipt>(workspaceId, model, async lease => {
    const approvedBy = meetingApproval(config.worker);
    if (!approvedBy || exchange !== config) throw Error('Meeting exchange approval denied');
    let payload: MeetingJob;
    if (model === primary) {
      payload = { model, system, prompt, account: lease.account };
    } else {
      const switchedBy = archiveLatchSwitched();
      if (model !== fallback || !archivePolicyApplies() || !archive.archiveBatchId || !switchedBy || lease.account) {
        throw Error('Meeting fallback denied');
      }
      payload = { model, system, prompt, switchedBy, archiveBatchId: archive.archiveBatchId };
    }
    // The courier may retry outside this async context. Bind the original source list and batch once.
    const sources = ctx.sources();
    const batch = archive.archiveBatchId ?? null;
    const verify = () => {
      if (config !== exchange || approvedBy !== meetingApproval(config.worker) ||
          (payload.model === fallback && (!archivePolicyApplies(archive) || !archiveLatchSwitched()))) {
        throw Error('Meeting exchange revoked');
      }
      return ctx.verify(lease, payload, approvedBy, 'receipt', sources, batch);
    };
    await ctx.verify(lease, payload, approvedBy, 'dispatch', sources, batch);
    let active = true;
    const beforeSend = async () => {
      if (!active) throw Error('Meeting exchange revoked');
      await verify();
    };
    let raw: unknown;
    try {
      raw = await config.request({ workspaceId, runId, worker: config.worker, payload, beforeSend });
    } catch { throw Error('Meeting exchange unavailable'); }
    finally { active = false; }
    await verify();
    const receipt = meetingReceipt.safeParse(raw);
    if (!receipt.success || (receipt.data.ok && (!receipt.data.content.trim() ||
        Object.keys(receipt.data.modelUsage)[0] !== model))) throw Error('Invalid meeting receipt');
    return receipt.data;
  }, out => !out.ok && out.reason !== 'failed');
}
