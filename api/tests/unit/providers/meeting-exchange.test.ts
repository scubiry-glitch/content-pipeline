import { AsyncResource } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channelFor, createCourier, createExecutor, relay, type Transport } from '../../../src/kernel/operations/computeExchange.js';
import { registerAccountSlots } from '../../../src/kernel/operations/accountSlots.js';
import { accountDigest, sealBella } from '../../../src/kernel/operations/bellaVault.js';
import { takeBellaUsage, withRunArchive } from '../../../src/lib/archiveBatch.js';
import { registerMeetingExchange, type MeetingRequest } from '../../../src/providers/meetingExchange.js';
import { executeMeetingComputation } from '../../../src/providers/meetingComputation.js';
import { ClaudeCliLLMProvider } from '../../../src/providers/claudeCliLlm.js';
import { getLLMRouter, LLMRouter } from '../../../src/providers/index.js';
import {
  canClaimStaged, exchangeClaimFilter, withMeetingSources, withStagedWorkspace,
} from '../../../src/modules/meeting-notes/runs/staged/meetingExchange.js';

const live = vi.hoisted(() => vi.fn(() => true));
const bound = vi.hoisted(() => vi.fn(() => 'volcano-beijing'));
vi.mock('../../../src/modules/run-routing/index.js', () => ({ workerAcceptsModule: live, getWorkerId: bound }));

const worker = 'volcano-beijing';
const owner = {
  node: worker, workspaceId: randomUUID(), runId: randomUUID(), meetingId: randomUUID(),
  instance: randomUUID(), workerId: 'mini:11:22',
};
const model = 'glm-5.3-flash';
const fallback = 'deepseek-v4.1-flash';
const master = randomBytes(32);
const pair = { name: 'test', uuid: randomUUID(), key: 'ak-' + randomUUID() };
const account = {
  id: accountDigest(pair.uuid), sealed: sealBella(master, owner.workspaceId, pair).toString('base64'),
};
const prompt = 'synthetic';
const system = 'SYS\n\nSHARED';
const job = { model, system, prompt, account };
let dir: string;
let env: NodeJS.ProcessEnv;
let unregister: (() => void) | undefined;
const success = (actual = model) => ({
  code: 0, stderr: '', stdout: JSON.stringify({
    type: 'result', result: 'OK HTTP 529', modelUsage: { [actual]: {} }, usage: {
      input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4, private: 'secret',
    },
  }),
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'exchange-meeting-test-'));
  const keyFile = join(dir, 'test.key');
  writeFileSync(keyFile, master, { mode: 0o600 });
  env = {
    MN_BELLA_CLAUDE_WRAPPER: '/private/claude-cli-wrapper.sh', MN_BELLA_KEY_FILE: keyFile,
    MN_ARCHIVE_BATCH_ID: 'test-batch', HOME: dir, PATH: '/bin:/usr/bin',
    DATABASE_URL: 'excluded', ANTHROPIC_API_KEY: 'excluded', MN_BELLA_SLOT_TOKEN: 'excluded',
  };
  vi.stubEnv('WORKER_ID', 'local-mac');
  vi.stubEnv('WORKER_EXCHANGE_TARGET', worker);
  vi.stubEnv('MEETING_EXCHANGE_APPROVED_BY', 'owner');
  vi.stubEnv('MN_MODEL_ACCOUNT', 'bella');
  vi.stubEnv('MN_STAGED_LLM', 'claude-cli');
  vi.stubEnv('MN_STAGED_CLAUDE_MODEL', model);
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://bella-openapi.ke.com');
  vi.stubEnv('MN_ARCHIVE_LATCH_FILE', join(dir, 'latch.json'));
  vi.stubEnv('MN_ARCHIVE_BATCH_ID', 'test-batch');
  vi.stubEnv('MN_CLI_429_RETRIES', '0');
});
afterEach(() => {
  bound.mockReturnValue(worker);
  unregister?.();
  unregister = undefined;
  takeBellaUsage(owner.runId);
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function setup(options: { allowed?: boolean; audit?: boolean; overflow?: boolean; owners?: (typeof owner)[] } = {}) {
  const events: string[] = [];
  const query = vi.fn(async (sql: string, args: unknown[]) => {
    events.push(sql);
    if (sql.includes('FROM mn_runs')) {
      const expected = options.owners?.find(item => item.runId === args[1]) ?? owner;
      expect(args).toEqual(expect.arrayContaining(Object.values(expected)));
      expect(sql).toContain("state='running'");
      expect(sql).toContain("metadata->>'mode'='staged'");
      expect(sql).toContain('dispatch_workers');
      expect(sql).toContain('kernel_bella_accounts');
      expect(sql).toContain('assets');
      return { rows: options.allowed === false ? [] : [{ confidentiality: 'internal' }] };
    }
    if (sql.includes('kernel_egress_audit')) {
      expect(args.slice(0, 2)).toEqual([options.owners?.find(item => item.workspaceId === args[0])?.workspaceId ??
        owner.workspaceId, 'webhook']);
      expect(args).toContain('owner');
      expect(JSON.stringify(args)).not.toContain(prompt);
      return { rows: options.audit === false ? [] : [{ id: randomUUID() }] };
    }
    if (sql.includes('FROM kernel_bella_accounts')) return {
      rows: options.overflow ? [] : [{ account_id: account.id, sealed: args[0] === owner.workspaceId
        ? Buffer.from(account.sealed, 'base64') : sealBella(master, String(args[0]), pair) }],
    };
    return { rows: [{ ok: true }] };
  });
  registerAccountSlots({ connect: async () => ({ query, release: vi.fn() }) }, 'bella', 1, { master, baseUrl: '' });
  const local = vi.fn(async () => { throw Error('local call'); });
  const provider = new ClaudeCliLLMProvider({ exec: local });
  const run = (archiveBatchId = 'test-batch') => withRunArchive({ runId: owner.runId, archiveBatchId },
    () => withStagedWorkspace(options.owners?.[0] ?? owner, () => provider.generate('SHARED' + prompt, {
      systemPrompt: 'SYS', cachePrefix: 'SHARED',
    })));
  return { run, local, query, events };
}

describe('Mini staged model dispatch', () => {
  it('guards claims before routing or accessing a local provider', async () => {
    const { run, local } = setup();
    const staged = { mode: 'staged', meetingId: owner.meetingId };
    expect(canClaimStaged(worker, owner.instance, staged)).toBe(false);
    await expect(run()).rejects.toThrow();
    expect(local).not.toHaveBeenCalled();
    unregister = registerMeetingExchange({ worker, request: vi.fn() });
    expect(canClaimStaged(worker, owner.instance, staged)).toBe(true);
    expect(canClaimStaged(worker, undefined, staged)).toBe(false);
    expect(canClaimStaged('laptop-worker', owner.instance, staged)).toBe(false);
    expect(canClaimStaged(worker, owner.instance, { ...staged, mode: 'multi-axis' })).toBe(false);
    expect(exchangeClaimFilter()).toContain("scope_kind='meeting'");
    expect(exchangeClaimFilter()).toContain("metadata->>'mode'='staged'");
    expect(exchangeClaimFilter()).toContain('kernel_bella_accounts');
    const router = new LLMRouter();
    const spare = { getName: () => 'spare', generate: vi.fn() };
    router.registerProvider(spare as never);
    await expect(router.generate(prompt, 'analysis', { provider: 'claude-cli' })).rejects.toThrow();
    await expect(router.generate(prompt, 'analysis', { provider: 'spare' })).rejects.toThrow();
    expect(spare.generate).not.toHaveBeenCalled();
    bound.mockReturnValueOnce('local-mac');
    expect(canClaimStaged(worker, owner.instance, staged)).toBe(false);
    live.mockReturnValueOnce(false);
    expect(canClaimStaged(worker, owner.instance, staged)).toBe(false);
    vi.stubEnv('MEETING_EXCHANGE_APPROVED_BY', '');
    expect(canClaimStaged(worker, owner.instance, staged)).toBe(false);
  });

  it('binds the laptop target explicitly and keeps ordinary Mini model calls local', async () => {
    const { run, local } = setup();
    const laptop = 'laptop-worker';
    vi.stubEnv('WORKER_EXCHANGE_TARGET', laptop);
    expect(() => registerMeetingExchange({ worker, request: vi.fn() })).toThrow();
    unregister = registerMeetingExchange({ worker: laptop, request: vi.fn() });
    bound.mockReturnValueOnce(laptop);
    expect(canClaimStaged(laptop, owner.instance, { mode: 'staged', meetingId: owner.meetingId })).toBe(true);
    unregister();
    vi.stubEnv('WORKER_EXCHANGE_TARGET', '');
    vi.stubEnv('MN_BELLA_CLAUDE_WRAPPER', env.MN_BELLA_CLAUDE_WRAPPER);
    expect(exchangeClaimFilter()).toBe('');
    await expect(run()).rejects.toThrow('Claude Bella process failed or timed out');
    expect(local).toHaveBeenCalledOnce();
  });

  it('commits a scoped audit before each attempt and holds the Mini slot while the wrapper computes', async () => {
    const { run, local, query, events } = setup();
    const request = vi.fn(async (req: MeetingRequest) => {
      expect(req).toMatchObject({ workspaceId: owner.workspaceId, runId: owner.runId, worker, payload: job });
      expect(JSON.stringify(req)).not.toContain(pair.uuid);
      expect(JSON.stringify(req)).not.toContain(pair.key);
      expect(events.at(-1)).toBe('COMMIT');
      expect(events.some(s => s.includes('pg_advisory_unlock'))).toBe(false);
      return executeMeetingComputation(req.workspaceId, req.payload, env, async (bin, args, input, childEnv) => {
        expect(bin).toBe(env.MN_BELLA_CLAUDE_WRAPPER);
        expect(input).toBe(prompt);
        expect(args).toEqual(expect.arrayContaining(['--no-session-persistence', '--strict-mcp-config', '--tools', '', '--disable-slash-commands']));
        expect(readFileSync(args[args.indexOf('--system-prompt-file') + 1], 'utf8')).toBe(system);
        expect(args.join(' ')).not.toContain(pair.uuid);
        expect(childEnv.MN_BELLA_SLOT_TOKEN).toBe(pair.uuid);
        expect(childEnv.MN_BELLA_KEY_FILE).toBeUndefined();
        expect(JSON.stringify(childEnv)).not.toContain('excluded');
        return success();
      });
    });
    unregister = registerMeetingExchange({ worker, request });
    expect(await run()).toMatchObject({ content: 'OK HTTP 529', model, usage: { inputTokens: 5, outputTokens: 4 } });
    expect(local).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
    expect(query.mock.calls.filter(([sql]) => sql.includes('kernel_egress_audit'))).toHaveLength(1);
    expect(events.at(-1)).toContain('pg_advisory_unlock');
    expect(takeBellaUsage(owner.runId)).toMatchObject({ models: { [model]: 1 }, fallback529: 0 });
  });

  it.each([{ allowed: false }, { audit: false }])('blocks stale ownership, hidden assets and missing audit receipts %j', async opts => {
    const { run, local, events } = setup(opts);
    const request = vi.fn();
    unregister = registerMeetingExchange({ worker, request });
    await expect(run()).rejects.toThrow();
    expect(local).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(events.at(-1)).toContain('pg_advisory_unlock');
  });

  it.each(['429', '529'])('retains the Mini batch latch, account cooldown and per-run audit for HTTP %s', async status => {
    const { run, query } = setup();
    const payloads: unknown[] = [];
    unregister = registerMeetingExchange({ worker, request: async req => {
      payloads.push(req.payload);
      return executeMeetingComputation(req.workspaceId, req.payload, env, async (_bin, _args, _prompt, child) => {
        if (payloads.length === 1) return { code: 1, stdout: '', stderr: 'HTTP ' + status + ' ' + pair.uuid };
        expect(child.MN_BELLA_SLOT_TOKEN).toBeUndefined();
        return success(fallback);
      });
    } });
    expect((await run()).model).toBe(fallback);
    expect((await run()).model).toBe(fallback);
    expect(payloads.map(p => (p as typeof job).model)).toEqual([model, fallback, fallback]);
    expect(query.mock.calls.filter(([sql]) => sql.includes('UPDATE kernel_bella_accounts'))).toHaveLength(1);
    expect(query.mock.calls.filter(([sql]) => sql.includes('kernel_egress_audit'))).toHaveLength(3);
    expect(takeBellaUsage(owner.runId)).toMatchObject({ models: { [fallback]: 2 }, ['fallback' + status]: 1 });
  });

  it('preserves the original account for overflow and never switches unapproved batches', async () => {
    const { run } = setup({ overflow: true });
    const request = vi.fn(async (req: MeetingRequest) => {
      expect(req.payload).toEqual({ ...job, account: null });
      return executeMeetingComputation(req.workspaceId, req.payload, env, async () => ({
        code: 0, stdout: JSON.stringify({ is_error: true, result: 'HTTP 429 ' + pair.uuid }), stderr: '',
      }));
    });
    unregister = registerMeetingExchange({ worker, request });
    await expect(run('other-batch')).rejects.toThrow('HTTP 429');
    expect(request).toHaveBeenCalledOnce();
    expect(takeBellaUsage(owner.runId)).toBeNull();
  });

  it('checks all source workspaces and audits the source ids even for a related summary or Stage 2 candidate', async () => {
    const laptop = 'laptop-worker';
    vi.stubEnv('WORKER_EXCHANGE_TARGET', laptop);
    bound.mockReturnValue(laptop);
    const { run, query } = setup({ owners: [{ ...owner, node: laptop }] });
    const sourceId = randomUUID();
    const courier = new AsyncResource('synthetic-courier');
    unregister = registerMeetingExchange({ worker: laptop, request: async r => {
      await courier.runInAsyncScope(r.beforeSend!);
      return executeMeetingComputation(r.workspaceId, r.payload, env, async () => success());
    } });
    await withMeetingSources([owner.meetingId, sourceId, sourceId], run);
    expect(query.mock.calls.find(([sql]) => sql.includes('kernel_egress_audit'))?.[1][8]).toEqual([owner.meetingId, sourceId]);
    const check = query.mock.calls.find(([sql]) => sql.includes('FROM mn_runs'));
    expect(check?.[0]).toContain('unnest');
    expect(check?.[1]).toContainEqual([sourceId]);
    const queries = query.mock.calls.filter(([sql]) => sql.includes('FROM mn_runs'));
    expect(queries).toHaveLength(3);
    for (const [, args] of queries) {
      expect(args[6]).toBe('test-batch');
      expect(args[8]).toEqual([sourceId]);
    }
  });

  it('rejects every additional Beijing source, even if a nested scope tries to replace it', async () => {
    const { run, events } = setup();
    const request = vi.fn();
    unregister = registerMeetingExchange({ worker, request });
    await expect(withMeetingSources([randomUUID()], () => withMeetingSources([owner.meetingId], run))).rejects.toThrow(/denied/);
    expect(request).not.toHaveBeenCalled();
    expect(events.some(sql => sql.includes('kernel_egress_audit'))).toBe(false);
  });

  it('does not send other meetings for replay under a single explicit Beijing assignment', async () => {
    const { replayAfterBackfill } = await import('../../../src/modules/meeting-notes/runs/staged/stage2Replay.js');
    const query = vi.fn(async () => ({ rows: [] }));
    const replay = await replayAfterBackfill({ db: { query } }, {
      anchor: {
        ...owner, meetingDate: '2026-01-12', personIds: [randomUUID()], rawNames: [], entityIds: [],
        entityNames: [], scopeIds: [], texts: [],
      },
      runId: owner.runId,
    });
    expect(query).not.toHaveBeenCalled();
    expect(replay.skipped).toBe('explicit-meeting-only');
  });

  it('round-trips over the encrypted spool to an isolated wrapper fixture without forwarding CLI settings', async () => {
    const { local } = setup();
    const wire: string[] = [];
    const channel = channelFor(worker, randomBytes(32));
    const send: Transport = async msg => {
      const reply = relay(join(dir, 'relay'), msg);
      wire.push(JSON.stringify([msg, reply]));
      return reply;
    };
    env.MN_BELLA_CLAUDE_WRAPPER = join(dir, 'claude-cli-wrapper.sh');
    writeFileSync(env.MN_BELLA_CLAUDE_WRAPPER, [
      '#!/bin/sh',
      'test -n "$MN_BELLA_SLOT_TOKEN" && test -z "$DATABASE_URL$ANTHROPIC_API_KEY$MN_BELLA_KEY_FILE" || exit 1',
      'test "$(cat)" = synthetic || exit 2',
      "echo '" + success().stdout + "'",
    ].join('\n'), { mode: 0o700 });
    const courier = createCourier(channel, send, join(dir, 'mini'));
    const executor = createExecutor(channel, send, join(dir, 'worker'), ['meeting'], async (_kind, task) => {
      const req = task as MeetingRequest;
      if (req.worker !== worker) throw Error();
      return executeMeetingComputation(req.workspaceId, req.payload, env);
    });
    await executor.tick();
    await courier.tick();
    unregister = registerMeetingExchange({ worker, request: async req => {
      const { beforeSend, ...task } = req;
      const reply = courier.request('meeting', task, false, beforeSend);
      await courier.tick();
      await executor.tick();
      await executor.drain();
      await executor.tick();
      await courier.tick();
      return reply;
    } });
    expect(getLLMRouter().getAvailableProviders()).toEqual(['claude-cli']);
    const { createPipelineLLMAdapter } = await import('../../../src/modules/meeting-notes/adapters/pipeline.js');
    const content = await withRunArchive({ runId: owner.runId, archiveBatchId: 'test-batch' },
      () => withStagedWorkspace(owner, () => createPipelineLLMAdapter().complete(prompt, { provider: 'claude-cli' })));
    expect(content).toBe('OK HTTP 529');
    expect(local).not.toHaveBeenCalled();
    for (const field of [prompt, pair.uuid, account.sealed, 'OK HTTP 529']) expect(wire.join('')).not.toContain(field);
  });

  it('checks ownership again on a courier retry without duplicating the audit', async () => {
    const permission = { allowed: true };
    const { run, events } = setup(permission);
    let attempts = 0;
    unregister = registerMeetingExchange({ worker, request: async req => {
      await req.beforeSend!();
      attempts++;
      permission.allowed = false;
      await req.beforeSend!();
      attempts++;
    } });
    await expect(run()).rejects.toThrow(/unavailable/);
    expect(attempts).toBe(1);
    expect(events.filter(s => s.includes('kernel_egress_audit'))).toHaveLength(1);
    expect(events.filter(s => s.includes('FROM mn_runs'))).toHaveLength(3);
  });

  it('drops a reply after cancellation or ownership loss, without switching the batch', async () => {
    const permission = { allowed: true };
    const { run, events } = setup(permission);
    unregister = registerMeetingExchange({ worker, request: async () => {
      permission.allowed = false;
      return { ok: false, reason: '429' };
    } });
    await expect(run()).rejects.toThrow(/authorization denied/);
    expect(takeBellaUsage(owner.runId)).toBeNull();
    expect(events.some(s => s.includes('UPDATE kernel_bella_accounts'))).toBe(false);
    expect(events.at(-1)).toContain('pg_advisory_unlock');
  });

  it('keeps simultaneous workspaces, prompts, encrypted credentials and reordered replies separate', async () => {
    const owners = [owner, { ...owner, runId: randomUUID(), workspaceId: randomUUID(), meetingId: randomUUID() }];
    const { local } = setup({ owners });
    const pending: (() => void)[] = [];
    unregister = registerMeetingExchange({ worker, request: async r => {
      const index = owners.findIndex(x => x.runId === r.runId && x.workspaceId === r.workspaceId);
      expect(index).toBeGreaterThanOrEqual(0);
      await new Promise<void>(resolve => {
        pending[index] = resolve;
        if (pending[0] && pending[1]) { pending[1](); pending[0](); }
      });
      return executeMeetingComputation(r.workspaceId, r.payload, env, async (_bin, _args, input) => ({
        ...success(), stdout: JSON.stringify({ result: 'HTTP 429 gw_status=529 ' + input, modelUsage: { [model]: {} } }),
      }));
    } });
    const provider = new ClaudeCliLLMProvider({ exec: local });
    const results = await Promise.all(owners.map(o => withRunArchive({
      runId: o.runId, archiveBatchId: 'test-batch',
    }, () => withStagedWorkspace(o, () => provider.generate(o.meetingId)))));
    expect(results.map(r => r.content)).toEqual(owners.map(o => 'HTTP 429 gw_status=529 ' + o.meetingId));
    for (const o of owners) expect(takeBellaUsage(o.runId)).toMatchObject({
      models: { [model]: 1 }, fallback429: 0, fallback529: 0,
    });
    expect(local).not.toHaveBeenCalled();
  });

  it.each(['quota', 'empty'])('cools the pooled account on %s without treating it as a gateway fallback', async reason => {
    const { run, events } = setup();
    const request = vi.fn(async () => ({ ok: false, reason }));
    unregister = registerMeetingExchange({ worker, request });
    await expect(run()).rejects.toThrow('claude CLI exit');
    expect(request).toHaveBeenCalledOnce();
    expect(events.some(s => s.includes('UPDATE kernel_bella_accounts'))).toBe(true);
    expect(takeBellaUsage(owner.runId)).toBeNull();
  });

  it('fails closed on invalid remote receipts and redacts transport errors', async () => {
    const { run, local } = setup();
    const request = vi.fn().mockRejectedValueOnce(Error(prompt + ' HTTP 429')).mockResolvedValue({ ok: true, content: prompt, model: 'sonnet' });
    unregister = registerMeetingExchange({ worker, request });
    await expect(run()).rejects.toThrow(/^Meeting exchange unavailable$/);
    await expect(run()).rejects.toThrow(/^Invalid meeting receipt$/);
    for (const invalid of [{ model: null }, { model }, { modelUsage: {} }, { modelUsage: { [model]: {}, [fallback]: {} } }]) {
      request.mockResolvedValueOnce({ ok: true, content: prompt, usage: {}, ...invalid });
      await expect(run()).rejects.toThrow(/^Invalid meeting receipt$/);
    }
    expect(takeBellaUsage(owner.runId)).toBeNull();
    expect(local).not.toHaveBeenCalled();
  });
});

describe('database-free meeting computation', () => {
  it('rejects commands, other models, misplaced accounts and unapproved fallbacks', async () => {
    const exec = vi.fn();
    for (const payload of [
      { ...job, args: ['--help'] }, { ...job, env: { HOME: '/tmp' } }, { ...job, model: 'sonnet' },
      { ...job, model: fallback }, { model: fallback, prompt, system, switchedBy: '429', archiveBatchId: 'other' },
      { ...job, account: { ...account, id: 'c'.repeat(64) } },
    ]) await expect(executeMeetingComputation(owner.workspaceId, payload, env, exec)).rejects.toThrow();
    await expect(executeMeetingComputation(randomUUID(), job, env, exec)).rejects.toThrow();
    await expect(executeMeetingComputation('not-a-workspace', { ...job, account: null }, env, exec)).rejects.toThrow();
    await expect(executeMeetingComputation(owner.workspaceId, job, {}, exec)).rejects.toThrow();
    expect(exec).not.toHaveBeenCalled();
  });

  it('returns only machine-readable status for failures and drops free-form CLI data', async () => {
    for (const [stderr, reason] of [['HTTP 529', '529'], ['{"code":1302}', 'quota'], ['permission denied', 'failed']]) {
      const output = await executeMeetingComputation(owner.workspaceId, job, env, async () => ({
        code: 1, stderr: stderr + ' ' + pair.uuid, stdout: prompt,
      }));
      expect(output).toEqual({ ok: false, reason });
    }
    const wrong = await executeMeetingComputation(owner.workspaceId, job, env, async () => success(fallback));
    expect(wrong).toEqual({ ok: false, reason: 'failed' });
    const output = await executeMeetingComputation(owner.workspaceId, job, env, async () => success());
    expect(JSON.stringify(output)).not.toContain('secret');
    await expect(executeMeetingComputation(owner.workspaceId, job, env, async () => {
      throw Error(pair.uuid);
    })).rejects.toThrow(/^Meeting CLI unavailable$/);
  });
});
