#!/bin/bash
# Build only the database-free sides and a synthetic round-trip probe.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../api"
dest="$(cd "$1" && pwd)"
compiler="$(node -p "require.resolve('esbuild/bin/esbuild',{paths:[require.resolve('tsx')]})")"
commit="$(node deploy/worker-commit.cjs)"
for entry in worker relay probe public; do
  source="src/scripts/compute-$entry.ts"
  if [ "$entry" = public ]; then source="src/scripts/vm46-public.ts"; fi
  "$compiler" "$source" --define:__WORKER_GIT_COMMIT__="\"$commit\"" --bundle --platform=node --format=cjs --target=node22 \
    --outfile="$dest/$entry.cjs" --metafile="$dest/$entry.meta.json"
  node - "$dest/$entry.meta.json" <<'NODE'
const meta = require(process.argv[2]);
const forbidden = Object.keys(meta.inputs).filter(p => /node_modules\/(pg|postgres|dotenv)\b|src\/db\/|databaseBoot/.test(p));
if (process.argv[2].endsWith('/public.meta.json') &&
    Object.keys(meta.inputs).some(p => !['src/scripts/vm46-public.ts','src/config/workerVersion.ts',
      'src/modules/content-library/moments/draft.ts'].includes(p))) throw Error('Unexpected public worker input');
if (forbidden.length) throw Error('Forbidden dependencies in compute bundle');
NODE
done
install -m 700 deploy/claude-cli-wrapper.sh "$dest/claude-cli-wrapper.sh"
node deploy/build-moment-inbox.cjs "$dest/moment-inbox.cjs"
test "$(node deploy/worker-commit.cjs)" = "$commit"
printf '%s\n' "$commit" > "$dest/commit"
cd "$dest"
shasum -a 256 worker.cjs relay.cjs probe.cjs public.cjs moment-inbox.cjs claude-cli-wrapper.sh
