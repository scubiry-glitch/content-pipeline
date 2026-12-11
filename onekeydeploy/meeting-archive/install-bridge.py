#!/usr/bin/env python3
"""Install the local mirror-to-meeting bridge and an isolated 99wiki watcher."""
import fcntl
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys

HOME_DIR = Path.home()
REPO = Path(__file__).resolve().parents[2]
API = REPO / 'api'
BASE = HOME_DIR / 'Library/Application Support/content-pipeline'
NODE = HOME_DIR / '.local/node/bin/node'
ENV = API / '.env'
BRIDGE = BASE / 'meeting-archive-bridge'
WATCH = BASE / 'meeting-archive-watch-99wiki'
TARGET = HOME_DIR / 'feishu-workspace/Weekly/99wiki/会议档案'


def main():
    if '--check' in sys.argv:
        assert NODE.is_file()
        assert (API / 'src/scripts/meeting-archive-bridge.ts').is_file()
        assert (BASE / 'meeting-archive-watch/watch.py').is_file()
        print('安装前置检查通过。')
        return
    code = """
import {query,closePool} from './src/db/connection.ts';
import {MeetingNoteChannelService} from './src/modules/meeting-notes/ingest/meetingNoteChannelService.ts';
const ws=(await query('SELECT id FROM workspaces WHERE slug=$1',['99wiki'])).rows[0];
if(!ws) throw new Error('99wiki workspace missing');
const old=(await query('SELECT id FROM meeting_note_sources WHERE workspace_id=$1 AND name=$2',[ws.id,'99wiki 会议原件归档'])).rows[0];
const source=old||await new MeetingNoteChannelService().createSource({name:'99wiki 会议原件归档',kind:'upload',workspaceId:ws.id,config:{defaults:{mode:'staged',workerHint:'laptop-worker'}}});
await query("UPDATE meeting_note_sources SET config=jsonb_set(config,'{defaults}',coalesce(config->'defaults','{}'::jsonb)||$2::jsonb) WHERE id=$1",[source.id,JSON.stringify({mode:'staged',workerHint:'laptop-worker'})]);
await query("UPDATE meeting_note_sources SET config=jsonb_set(config,'{defaults}',coalesce(config->'defaults','{}'::jsonb)||$2::jsonb) WHERE workspace_id=(SELECT id FROM workspaces WHERE slug='default') AND name=$1",['会议档案归档导入',JSON.stringify({mode:'staged',workerHint:'laptop-worker'})]);
console.log(JSON.stringify({workspace:ws.id,source:source.id}));await closePool();
"""
    settings = json.loads(subprocess.run([str(NODE), '--no-warnings', '--env-file=' + str(ENV), '--import', 'tsx', '--input-type=module', '-e', code], cwd=API, check=True, capture_output=True, text=True).stdout)
    for folder in [BRIDGE, WATCH, TARGET]:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    original = (BASE / 'meeting-archive-watch/watch.py').read_text()
    original = original.replace("'mode': 'auto'", "'mode': 'staged'")
    (BASE / 'meeting-archive-watch/watch.py').write_text(original)
    original = original.replace("'sourceId': self.source,", "'sourceId': self.source, 'workspaceId': self.workspace,")
    original = original.replace("parser.add_argument('--source', required=True)", "parser.add_argument('--source', required=True)\n    parser.add_argument('--workspace', required=True)")
    original = original.replace("api = MeetingsAPI(int(settings['PORT']), settings['ADMIN_API_KEY'], args.source)", "api = MeetingsAPI(int(settings['PORT']), settings['ADMIN_API_KEY'], args.source)\n    api.workspace = args.workspace")
    (WATCH / 'watch.py').write_text(original)
    (WATCH / 'watch.py').chmod(0o700)
    # Reuse the existing local extraction tool. No originals or secrets enter the repository.
    extractor = WATCH / 'extract-text'
    if not extractor.exists():
        extractor.symlink_to(BASE / 'meeting-archive-watch/extract-text')
    watch_cmd = ['/usr/bin/python3', '-B', str(WATCH / 'watch.py'), '--archive', str(TARGET), '--state', str(WATCH), '--source', settings['source'], '--workspace', settings['workspace'], '--env-file', str(ENV)]
    subprocess.run(watch_cmd + ['--initialize'], check=True)
    runner = BRIDGE / 'run.py'
    runner.write_text('''import fcntl,subprocess\nfrom pathlib import Path\nbase=Path(__file__).parent\nwith (base/'run.lock').open('a') as lock:\n try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)\n except BlockingIOError: raise SystemExit(0)\n raise SystemExit(subprocess.run(''' + repr([str(NODE), '--no-warnings', '--env-file=' + str(ENV), '--import', 'tsx', str(API / 'src/scripts/meeting-archive-bridge.ts'), '--apply']) + ',cwd=' + repr(str(API)) + ''').returncode)\n''')
    runner.chmod(0o700)
    jobs = [
        ('com.contentpipeline.meeting-archive-watch-99wiki', watch_cmd, WATCH, 60),
        ('com.contentpipeline.meeting-archive-bridge', ['/usr/bin/python3', '-B', str(runner)], BRIDGE, 900),
    ]
    for label, command, log_dir, interval in jobs:
        plist = HOME_DIR / 'Library/LaunchAgents' / (label + '.plist')
        value = dict(Label=label, ProgramArguments=command, WorkingDirectory=str(API), RunAtLoad=True, StartInterval=interval, StandardOutPath=str(log_dir / 'watch.log'), StandardErrorPath=str(log_dir / 'errors.log'), Umask=0o077)
        with plist.open('wb') as f:
            plistlib.dump(value, f)
        plist.chmod(0o600)
        domain = 'gui/' + str(os.getuid())
        subprocess.run(['launchctl', 'bootout', domain + '/' + label], capture_output=True)
        subprocess.run(['launchctl', 'bootstrap', domain, str(plist)], check=True)
    print('已启用两个本机任务。历史转存及后续增量见 meeting-archive-bridge/last-run.json。')


if __name__ == '__main__':
    main()
