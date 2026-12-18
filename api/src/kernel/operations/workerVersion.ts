import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asCommit } from '../../config/workerVersion.js';

export const sourcePaths = [
  'api/src', 'api/config/run-routing.json', 'api/package.json', 'api/tsconfig.json',
  'scripts/quality-review-runner',
];
export function commitFromSource(head: () => string, clean: () => boolean) {
  try {
    const before = asCommit(head());
    if (before !== 'unknown' && clean() && head() === before) return before;
  } catch { /* No Git or inaccessible checkout. Never guess from another installation. */ }
  return 'unknown';
}

// Release snapshots have no .git. Cover contents and relative paths, not mtime or the deployment directory.
export function sourceDigest(root: string) {
  const hash = createHash('sha256');
  function visit(relative: string) {
    const path = resolve(root,relative);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const child of readdirSync(path).sort()) visit(relative+'/'+child);
    } else if (stat.isFile()) {
      hash.update(relative+'\0').update(createHash('sha256').update(readFileSync(path)).digest());
    } else throw Error('Unexpected worker source entry');
  }
  for (const path of sourcePaths) visit(path);
  return hash.digest('hex');
}

export function releaseCommit(stamp: unknown, digest: () => string) {
  const data = stamp as { commit?:unknown; digest?:unknown } | null;
  if (data && typeof data.digest === 'string' && /^[a-f0-9]{64}$/.test(data.digest) && data.digest === digest()) {
    return asCommit(data.commit);
  }
  return 'unknown';
}

function identify() {
  // Resolve the launched code, not the shell's working directory or a Git variable inherited from a parent.
  // @ts-expect-error The API type-checks as CommonJS but tsx starts Node ESM here.
  const dir = typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));
  const root = resolve(dir, '../../../..');
  const stamp = resolve(root,'.worker-release.json');
  try {
    if (existsSync(stamp)) return releaseCommit(JSON.parse(readFileSync(stamp,'utf8')),()=>sourceDigest(root));
    if (!existsSync(resolve(root,'.git')) || !dir.endsWith('/api/src/kernel/operations')) return 'unknown';
    const git = (args:string[]) => execFileSync('git',args,{
      cwd:root,env:{PATH:'/usr/bin:/bin:/usr/local/bin',GIT_OPTIONAL_LOCKS:'0'},encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore'],
    }).trim();
    return commitFromSource(() => git(['rev-parse','HEAD']),
      () => !git(['status','--porcelain','--untracked-files=normal','--',...sourcePaths]));
  } catch { return 'unknown'; }
}

// Load once. A checkout moving under a long-running process must not advance its reported version.
const loaded = identify();
export function runtimeCommit() { return loaded; }
export function buildLabel(host: string, peer?: () => string) {
  if (!peer) return host;
  let version = 'unknown';
  try { version = asCommit(peer()); } catch { /* Keep reporting the host if a peer goes offline. */ }
  return host+'/'+version;
}
