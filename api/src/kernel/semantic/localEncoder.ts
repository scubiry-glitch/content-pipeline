import { spawn } from 'node:child_process';
import { join } from 'node:path';

export function encodeLocal(root: string, texts: string[], timeout = 600000): Promise<number[][][]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      join(root, 'venv/bin/python'),
      ['-I', join(process.cwd(), 'scripts', 'knowledge', 'local-encoder.py'), root],
      { stdio: ['pipe', 'pipe', 'ignore'], timeout, env: { PATH: '/usr/bin:/bin' } },
    );
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (s: string) => {
      output += s;
    });
    const fail = () => reject(new Error('本地语义编码失败，请检查模型、哈希和 Python 环境'));
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.on('close', (code) => {
      if (code !== 0) return fail();
      try {
        const result = JSON.parse(output);
        if (
          !Array.isArray(result) ||
          result.length !== texts.length ||
          !result.every(
            (r) =>
              Array.isArray(r) &&
              r.every(
                (v) => Array.isArray(v) && (v.length === 512 || v.length === 768) && v.every(Number.isFinite),
              ),
          )
        )
          return fail();
        resolve(result);
      } catch {
        fail();
      }
    });
    child.stdin.end(JSON.stringify(texts));
  });
}
