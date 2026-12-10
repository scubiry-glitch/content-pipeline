/** 归档抽取工具链路径：ARCHIVE_PANDOC / ARCHIVE_PYTHON 可覆盖，未设置用平台默认。
 *  env 读取集中在 src/config/（ADR-007 棘轮）。 */
import { homedir } from 'node:os';
import { join } from 'node:path';

export function resolveArchiveTools(env: NodeJS.ProcessEnv = process.env) {
  return {
    pandoc: env.ARCHIVE_PANDOC || join(homedir(), '.local/bin/pandoc'),
    python:
      env.ARCHIVE_PYTHON ||
      join(homedir(), 'Library/Application Support/content-pipeline/archive-ingest/.venv/bin/python'),
  };
}
