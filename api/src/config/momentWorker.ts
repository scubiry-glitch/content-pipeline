import { constants, closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, isAbsolute } from 'node:path';

export const writingDir = () => process.env.MOMENT_INBOX_STATE?.trim()
  || join(homedir(), 'Library/Application Support/content-pipeline/moment-inbox');

export function momentWorkerEnabled(env: NodeJS.ProcessEnv): true | string | null {
  if (env.MOMENTS_ENABLED !== 'true') return null;
  const known =
    env.WORKER_ID === 'laptop-worker' ||
    env.WORKER_ID === 'volcano-beijing' ||
    env.WORKER_ID === 'local-mac';
  return known && env.MOMENTS_WORKER_HOST === hostname()
    ? true : '[source-moments] 当前机器未绑定，已跳过';
}

function readDatabaseUrl(file: string) {
  if (!isAbsolute(file)) throw Error('小笺数据库配置路径须为绝对路径');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 8192 || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) {
      throw Error('小笺数据库配置须为当前用户的私有文件');
    }
    return readFileSync(fd, 'utf8').trim();
  } finally {
    closeSync(fd);
  }
}

type Mode = { kind: 'waiting' } | { kind: 'database'; connectionString: string };

export function standaloneMode(env: NodeJS.ProcessEnv): Mode {
  const dsn = env.MOMENTS_DATABASE_URL?.trim();
  const file = env.MOMENTS_DATABASE_URL_FILE?.trim();
  if (!file && !dsn) return { kind: 'waiting' };
  if (file && dsn) throw Error('小笺数据库配置重复');
  const connectionString = file ? readDatabaseUrl(file) : dsn!;
  // node-postgres accepts query parameters that can override the address in the authority.
  const url = URL.parse(connectionString);
  if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !url.username || url.pathname.length < 2 ||
      url.hash || [...url.searchParams.keys()].some(k => k !== 'sslmode')) {
    throw Error('小笺数据库须为回环连接，并明确指定用户和数据库');
  }
  return { kind: 'database', connectionString };
}
