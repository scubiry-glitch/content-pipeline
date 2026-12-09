/** G3.1：database/MIGRATIONS.md 里的文件数要和文件系统一致（改目录要同步改文档） */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const API = join(REPO, 'api');
const doc = readFileSync(join(REPO, 'database/MIGRATIONS.md'), 'utf8');
const sqlCount = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.sql')).length : 0);

describe('MIGRATIONS.md 与文件系统一致', () => {
  it('各来源的文件数', () => {
    const checks: [string, number][] = [
      ['api/src/db/migrations/', sqlCount(join(API, 'src/db/migrations'))],
      ['api/src/modules/meeting-notes/migrations/', sqlCount(join(API, 'src/modules/meeting-notes/migrations'))],
      ['api/src/modules/content-library/migrations/', sqlCount(join(API, 'src/modules/content-library/migrations'))],
      ['api/src/modules/ceo/migrations/', sqlCount(join(API, 'src/modules/ceo/migrations'))],
      ['api/src/modules/expert-library/migrations/', sqlCount(join(API, 'src/modules/expert-library/migrations'))],
    ];
    for (const [dir, n] of checks) {
      const m = doc.match(new RegExp('\\| `' + dir + '` \\| (\\d+)'));
      expect(m, `文档里找不到 ${dir} 这一行`).not.toBeNull();
      expect(Number(m![1]), dir).toBe(n);
    }
  });

  it('db/migrations 的重号组和缺号', () => {
    const nums = readdirSync(join(API, 'src/db/migrations')).map((f) => f.slice(0, 3)).sort();
    const dup = [...new Set(nums.filter((n, i) => nums.indexOf(n) !== i))];
    expect(dup).toEqual(['003', '004', '005', '006', '007', '043']);
    for (const n of ['014', '015']) expect(nums).not.toContain(n);
  });
});
