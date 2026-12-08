#!/bin/bash
set -euo pipefail
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
runtime="$HOME/Library/Application Support/content-pipeline/feishu-archive"
mkdir -p "$runtime"
copy() { install -m 700 "$here/$1" "$runtime/$1.new" && mv "$runtime/$1.new" "$runtime/$1"; }
case "${1:-}" in
  sync)
    copy sync.py
    /usr/bin/python3 "$here/launchd_agent.py" sync 900 "$runtime" /usr/bin/python3 "$runtime/sync.py"
    ;;
  broker)
    test -f "$2"  # Exact JSON array of the 69 previously held meeting hashes.
    /usr/bin/python3 -c 'import json,re,sys; a=json.load(open(sys.argv[1])); assert isinstance(a,list) and len(set(a))==len(a)==69 and all(re.fullmatch("[0-9a-f]{64}",s) for s in a)' "$2"
    install -m 600 "$2" "$runtime/meeting-holds.json.new"
    mv "$runtime/meeting-holds.json.new" "$runtime/meeting-holds.json"
    for f in sync.py bella_jobs.py manage.py broker.py; do copy "$f"; done
    node "$here/build-worker.cjs" "$runtime/worker.tar.gz"
    ;;
  clearance|writer|publisher)
    test -f "$2"  # Env file for the Mac mini's local author, never copied to laptop.
    node - "$here" "$runtime" "$1" <<'JS'
const path=require('node:path'),fs=require('node:fs');
const req=require('node:module').createRequire(path.resolve(process.argv[2],'../../api/package.json'));
const build=require('node:module').createRequire(req.resolve('tsx'))('esbuild');
const files=process.argv[4]==='clearance'?['public-check']:['public-check','write-result'];
for (const name of files) {
  const out=path.join(process.argv[3],name+'.cjs');
  build.buildSync({entryPoints:[path.join(process.argv[2],name+'.ts')],outfile:out+'.new',bundle:true,
    nodePaths:[path.resolve(process.argv[2],'../../api/node_modules')],platform:'node',format:'cjs',target:'node22',external:['pg-native']});
  fs.renameSync(out+'.new',out);
}
JS
    /usr/bin/python3 - "$runtime/local-db.json" "$(command -v node)" "$2" <<'PYCFG'
import sys,json
from pathlib import Path
p=Path(sys.argv[1]);tmp=p.with_suffix('.new')
tmp.write_text(json.dumps({'node':sys.argv[2],'env':str(Path(sys.argv[3]).resolve(strict=True))}))
tmp.replace(p)
PYCFG
    copy bella_jobs.py
    if [ "$1" != publisher ]; then exit 0; fi
    copy publish.py
    /usr/bin/python3 "$here/launchd_agent.py" publish 60 "$runtime" /usr/bin/python3 "$runtime/publish.py" "$(command -v node)" "$2"
    ;;
  *) echo "Expected sync | broker <holds-json> | clearance <local-env-file> | publisher <local-env-file>" >&2; exit 2 ;;
esac
