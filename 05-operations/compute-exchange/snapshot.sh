#!/bin/bash
# Prepare an immutable Mini release with a verified manifest. Does not restart any service.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
case "${1-}" in /*) dest="$1";; *) echo 'Expected absolute new directory' >&2; exit 2;; esac
mkdir -m700 "$dest"
commit="$(git rev-parse HEAD)"
git archive "$commit" api/src api/config/run-routing.json api/package.json api/tsconfig.json scripts/quality-review-runner | tar -xf - -C "$dest"
ln -s "$PWD/node_modules" "$dest/node_modules"
ln -s "$PWD/api/node_modules" "$dest/api/node_modules"
ln -s "$PWD/data" "$dest/data"
cd "$dest/api"
node --import tsx --input-type=module - "$dest" "$commit" <<'NODE'
import { writeFileSync } from 'node:fs';
import { sourceDigest } from './src/kernel/operations/workerVersion.ts';
const [root,commit]=process.argv.slice(2);
writeFileSync(root+'/.worker-release.json',JSON.stringify({commit,digest:sourceDigest(root)}),{flag:'wx',mode:0o600});
NODE
node --import tsx --input-type=module - "$commit" <<'NODE'
import { runtimeCommit } from './src/kernel/operations/workerVersion.ts';
if (runtimeCommit()!==process.argv[2]) throw Error('Release manifest mismatch');
console.log('Verified snapshot',runtimeCommit());
NODE
