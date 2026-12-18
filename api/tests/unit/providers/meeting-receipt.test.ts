import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { executeMeetingComputation } from '../../../src/providers/meetingComputation.js';

const model = 'glm-5.3-flash';
const env = { MN_BELLA_CLAUDE_WRAPPER: '/mock/claude-cli-wrapper.sh' };
const job = { model, system: '', prompt: 'x', account: null };
const run = (data: object, code = 0, stderr = '') => executeMeetingComputation(
  randomUUID(), job, env, async () => ({ code, stderr, stdout: JSON.stringify(data) }),
);

describe('meeting model evidence', () => {
  it('requires one unambiguous modelUsage entry independent of the requested model', async () => {
    for (const modelUsage of [
      undefined, null, {}, [], [model], { [model]: [] }, { [model]: null }, { [model]: 'wrong' },
      { [model]: {}, unknown: null }, { [model]: {}, [model.toUpperCase()]: {} }, { other: {} },
    ]) {
      expect(await run({ result: 'ok', model, modelUsage })).toEqual({ ok: false, reason: 'failed' });
    }
    const result = await run({ type: 'result', subtype: 'success', result: 'HTTP 429',
      modelUsage: { [model.toUpperCase()]: { cacheReadInputTokens: 5, private: 'redacted' } } });
    expect(result).toMatchObject({ ok: true, modelUsage: { [model]: {} } });
    expect(JSON.stringify(result)).not.toContain('redacted');
  });

  it('runs the shipped wrapper in a clean synthetic HOME and rejects fake status markers', async () => {
    const HOME = mkdtempSync(join(tmpdir(), 'mn-receipt-'));
    try {
      mkdirSync(join(HOME, '.claude'));
      writeFileSync(join(HOME, '.claude/settings.json'), JSON.stringify({ env: {
        ANTHROPIC_BASE_URL: 'https://bella-openapi.ke.com', ANTHROPIC_AUTH_TOKEN: 'fixture',
        CLAUDE_CODE_EXTRA_BODY: '{"model":"override"}',
      } }));
      const bin = join(HOME, 'fake-claude');
      writeFileSync(bin, [
        '#!/bin/sh',
        'test -z "$CLAUDE_CODE_EXTRA_BODY$MN_MEETING_EXCHANGE" || exit 3',
        'case "$(cat)" in',
        '  fake) echo "opaque body gw_status=529" >&2; exit 1;;',
        '  limited) echo "API Error: 429 {}" >&2; exit 1;;',
        'esac',
        "echo '" + JSON.stringify({ type: 'result', result: 'HTTP 529', modelUsage: { [model]: {} } }) + "'",
      ].join('\n'), { mode: 0o700 });
      const compute = (prompt: string) => executeMeetingComputation(randomUUID(), { ...job, prompt }, {
        HOME, PATH: '/bin:/usr/bin', MN_BELLA_CLAUDE_WRAPPER: resolve('deploy/claude-cli-wrapper.sh'),
        CLAUDE_CLI_REAL_BIN: bin,
      });
      expect(await compute('ok')).toMatchObject({ ok: true, content: 'HTTP 529' });
      expect(await compute('fake')).toEqual({ ok: false, reason: 'failed' });
      expect(await compute('limited')).toEqual({ ok: false, reason: '429' });
    } finally { rmSync(HOME, { recursive: true, force: true }); }
  });

  it('preserves real gateway failures without reacting to prose, unrelated numbers or untrusted subtypes', async () => {
    for (const stderr of ['429', '529 {test}', 'permission denied, HTTP 429', 'opaque body gw_status=529']) {
      expect(await run({}, 1, stderr)).toEqual({ ok: false, reason: 'failed' });
    }
    expect(await run({ subtype: 'error_HTTP 429', result: 'denied' })).toEqual({ ok: false, reason: 'failed' });
    expect(await run({ is_error: true, result: 'API Error: 429 {"error":{}}' })).toEqual({ ok: false, reason: '429' });
    expect(await run({}, 1, '[claude-cli-wrapper] gw_status=529')).toEqual({ ok: false, reason: '529' });
    expect(await run({}, 1, '{"status":429,"error":{"type":"rate_limit_error"}}')).toEqual({ ok: false, reason: '429' });
    expect(await run({ result: 'HTTP 429', modelUsage: { [model]: {} } }, 0, 'HTTP 529')).toMatchObject({ ok: true });
  });
});
