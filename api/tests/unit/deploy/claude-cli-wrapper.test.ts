import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WRAPPER = fileURLToPath(new URL('../../../deploy/claude-cli-wrapper.sh', import.meta.url));

describe('claude-cli-wrapper.sh', () => {
  it('systemd 未设 HOME 时按当前用户兜底，不再因 set -u 直接 exit 1', () => {
    const r = spawnSync('bash', [WRAPPER, '-p', '--model', 'glm-5.3-flash'], {
      env: { PATH: '/usr/bin:/bin', CLAUDE_CLI_REAL_BIN: '/usr/bin/true' },
      input: 'hi',
      encoding: 'utf8',
    });
    expect(r.stderr).not.toMatch(/unbound variable/);
    expect(r.status).not.toBe(1);
  });
});
