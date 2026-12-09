import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ADR-007 G1.3：运行期数据（wiki、上传的会议文件）不得被 git 跟踪。
const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));

function lsFiles(prefix: string): string[] {
  const out = execFileSync('git', ['ls-files', prefix], { cwd: repoRoot, encoding: 'utf8' });
  return out.split('\n').filter(Boolean);
}

describe('运行期数据不在 git 里（ADR-007 G1.3）', () => {
  it('.gitignore 覆盖三个数据目录', () => {
    const ignore = readFileSync(resolve(repoRoot, '.gitignore'), 'utf8');
    for (const p of ['data/content-wiki/', 'uploads/', 'api/uploads/']) expect(ignore).toContain(p);
  });

  it('git ls-files 对三个数据目录为空', () => {
    for (const p of ['data/content-wiki', 'uploads', 'api/uploads']) {
      const files = lsFiles(p);
      expect(files, `${p} 下有 ${files.length} 个被跟踪的文件，如 ${files[0] ?? ''}`).toEqual([]);
    }
  });

  it('被跟踪的媒体/文档文件只出现在测试 fixtures 里', () => {
    const tracked = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' }).split('\n');
    const media = tracked.filter((f) => /\.(pdf|docx|m4a|mp3|mp4|wav|aac)$/i.test(f));
    const outside = media.filter((f) => !/^api\/tests\/fixtures\//.test(f));
    expect(outside, '这些像是真实会议文件：\n' + outside.join('\n')).toEqual([]);
  });
});
