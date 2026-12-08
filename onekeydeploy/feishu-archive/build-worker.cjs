// Build from the repo's installed dependencies without contacting a package registry.
const { createRequire } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const api = createRequire(path.resolve(__dirname, '../../api/package.json'));
const builder = createRequire(api.resolve('tsx'))('esbuild');
const output = process.argv[2];
if (!output) throw Error('Expected absolute output tarball');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-worker-'));
try {
  builder.buildSync({
    entryPoints: [path.join(__dirname, 'parse.ts')],
    outfile: path.join(tmp, 'parse.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['pdf-parse'],
  });
  execFileSync('/usr/bin/xcrun', [
    'clang',
    '-fobjc-arc',
    '-mmacosx-version-min=11.0',
    '-arch',
    'x86_64',
    '-arch',
    'arm64',
    '-framework',
    'Foundation',
    '-framework',
    'PDFKit',
    path.join(__dirname, 'pdf-text.m'),
    '-o',
    path.join(tmp, 'pdf-text'),
  ]);
  for (const file of ['worker.py', 'bella.py', 'launchd_agent.py'])
    fs.copyFileSync(path.join(__dirname, file), path.join(tmp, file));
  execFileSync('/usr/bin/tar', ['-czf', output + '.new', '-C', tmp, '.']);
  fs.renameSync(output + '.new', output);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
