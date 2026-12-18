// Run from api/. 火山北京收件箱 worker：不含数据库驱动、会议引擎和 HTTP 服务。
const { createRequire } = require('node:module');
const { build } = createRequire(require.resolve('tsx'))('esbuild');
const cleanBuild = require('./worker-commit.cjs');
const commit = cleanBuild();
const outfile = process.argv[2];
if (!outfile?.endsWith('/moment-inbox.cjs')) throw Error('Supply a destination ending in /moment-inbox.cjs');
build({
  define: { __WORKER_GIT_COMMIT__: JSON.stringify(commit) },
  entryPoints: ['src/scripts/moment-inbox.ts'],
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  bundle: true,
  outfile,
  metafile: true,
})
  .then((result) => {
    if (cleanBuild() !== commit) throw Error('Sources changed during build');
    const names = Object.keys(result.metafile.inputs);
    const bad = names.filter((p) => /\/meeting-notes\/|src\/server\.ts|src\/db\/|node_modules\/pg(?:-|\/)/.test(p));
    if (bad.length) throw Error('unexpected module in inbox bundle: ' + bad.join(', '));
    console.log('Verified inbox worker bundle', names.length, 'inputs');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
