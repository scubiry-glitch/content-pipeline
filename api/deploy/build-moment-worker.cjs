// Run from api/. Keep unrelated jobs and the meeting engine out of the Beijing bundle.
const { createRequire } = require('node:module');
const { build } = createRequire(require.resolve('tsx'))('esbuild');
const outfile = process.argv[2];
if (!outfile?.endsWith('/moment-worker.cjs')) throw Error('Supply a destination ending in /moment-worker.cjs');
build({
  entryPoints: ['src/scripts/moment-worker.ts'],
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  bundle: true,
  external: ['pg'],
  outfile,
  metafile: true,
  plugins: [
    {
      name: 'public-worker-only',
      setup(ctx) {
        ctx.onResolve({ filter: /.*/ }, (args) => {
          if (
            (args.importer.endsWith('/jobs/registry.ts') &&
              args.kind === 'dynamic-import' &&
              !args.path.includes('run-routing/') &&
              !args.path.includes('/moments/')) ||
            args.path.includes('meeting-notes/')
          )
            return { path: 'local-only', namespace: 'blocked' };
        });
        ctx.onLoad({ filter: /.*/, namespace: 'blocked' }, () => ({
          contents: "throw Error('local-only module');",
        }));
      },
    },
  ],
})
  .then((result) => {
    const names = Object.keys(result.metafile.inputs);
    if (names.some((p) => /\/meeting-notes\/|src\/server\.ts|src\/db\/connection\.ts/.test(p)))
      throw Error('unexpected private module');
    console.log('Verified public worker bundle', names.length, 'inputs');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
