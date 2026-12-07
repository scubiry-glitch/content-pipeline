// api/src/kernel/wiki/atomicWrite.ts
// Wiki 原子写盘（ADR-006 P1.6）：先写同目录临时文件，再 rename 原子替换，
// 中途崩溃或抛错自动清理临时文件，保证目标路径绝不残留半截文件。

import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface AtomicWriteOptions {
  /** 测试注入钩子：在写完临时文件、rename 之前触发（用于模拟进程中断/写盘异常） */
  beforeRename?: (tmpPath: string) => Promise<void> | void;
  /** 是否在 rename 前调用 fd.sync() 落盘（默认 true） */
  fsync?: boolean;
}

export async function writeFileAtomic(
  targetPath: string,
  content: string,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  const dir = dirname(targetPath);
  const base = basename(targetPath);
  await mkdir(dir, { recursive: true });

  const suffix = `${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
  const tmpPath = join(dir, `.${base}.${suffix}.tmp`);

  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(tmpPath, 'w', 0o644);
    await handle.writeFile(content, 'utf8');
    if (opts.fsync !== false) {
      await handle.sync();
    }
    await handle.close();
    handle = null;

    if (opts.beforeRename) {
      await opts.beforeRename(tmpPath);
    }

    await rename(tmpPath, targetPath);
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await unlink(tmpPath).catch(() => {});
    throw err;
  }
}
