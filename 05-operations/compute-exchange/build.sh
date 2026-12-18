#!/bin/bash
# Build only the database-free sides and a synthetic round-trip probe.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../api"
dest="$(cd "$1" && pwd)"
compiler="$(node -p "require.resolve('esbuild/bin/esbuild',{paths:[require.resolve('tsx')]})")"
for entry in worker relay probe; do
  "$compiler" "src/scripts/compute-$entry.ts" --bundle --platform=node --format=cjs --target=node22 \
    --outfile="$dest/$entry.cjs" --metafile="$dest/$entry.meta.json"
  node - "$dest/$entry.meta.json" <<'NODE'
const meta = require(process.argv[2]);
const forbidden = Object.keys(meta.inputs).filter(p => /node_modules\/(pg|postgres|dotenv)\b|src\/db\/|databaseBoot/.test(p));
if (forbidden.length) throw Error('Forbidden dependencies in compute bundle');
NODE
done
install -m 700 deploy/claude-cli-wrapper.sh "$dest/claude-cli-wrapper.sh"
cd "$dest"
shasum -a 256 worker.cjs relay.cjs probe.cjs claude-cli-wrapper.sh
