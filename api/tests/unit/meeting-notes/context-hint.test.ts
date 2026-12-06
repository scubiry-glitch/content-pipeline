import { describe, it, expect, vi } from 'vitest';
import { extractListOverChunks } from '../../../src/modules/meeting-notes/axes/_shared.js';

function deps() {
  const completeWithSystem = vi.fn(async () => '[]');
  return {
    completeWithSystem,
    deps: {
      llm: { completeWithSystem },
      expertApplication: { shouldSkipExpertAnalysis: () => false },
    } as any,
  };
}

describe('extractListOverChunks contextHint', () => {
  it('把已知人物名单附加到 system prompt', async () => {
    const d = deps();
    await extractListOverChunks(d.deps, null, 'SYS', (c) => c, '正文', { contextHint: '已知人物名单：\n- 张伟' });
    const sys = (d.completeWithSystem.mock.calls[0] as any[])[0] as string;
    expect(sys).toMatch(/SYS\n\n已知人物名单：\n- 张伟$/);
  });
  it('无 hint 时 system prompt 不变', async () => {
    const d = deps();
    await extractListOverChunks(d.deps, null, 'SYS', (c) => c, '正文');
    expect(((d.completeWithSystem.mock.calls[0] as any[])[0] as string).endsWith('SYS')).toBe(true);
  });
});
