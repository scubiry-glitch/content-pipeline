#!/usr/bin/env python3
"""Connect the existing public affairs workspace after this change is merged into main."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import shutil
import sqlite3
import subprocess
from types import SimpleNamespace

REPO = Path(__file__).resolve().parents[2]
API = REPO / 'api'
BASE = Path.home() / 'Library/Application Support/content-pipeline'
STATE = BASE / 'meeting-archive-watch-public-affairs'
TARGET = Path.home() / 'feishu-workspace/Weekly/public-affairs/会议档案'
NODE = Path.home() / '.local/node/bin/node'
LABEL = 'com.contentpipeline.meeting-archive-watch-public-affairs'

CONFIGURE = r'''
import {getClient,closePool} from './src/db/connection.ts';
import {MeetingNoteChannelService} from './src/modules/meeting-notes/ingest/meetingNoteChannelService.ts';
import {readArchiveSettings,saveArchiveSettings} from './src/modules/content-library/sources/archive/settings.ts';
import fs from 'node:fs';
const id=process.argv[1],backup=process.argv[2],c=await getClient();
try {
 await c.query('BEGIN');
 const ws=(await c.query('SELECT id,name,slug,owner_id,settings FROM workspaces WHERE id=$1 FOR UPDATE',[id])).rows[0];
 if(!ws||ws.name!=='公共事务线')throw Error('Expected the existing public affairs workspace');
 const constraint=(await c.query("SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=to_regclass('archive_raw_records') AND conname='archive_raw_records_source_domain_check'")).rows[0];
 if(!constraint?.definition.includes("'public-affairs'"))throw Error('Apply content-library migration 036 before enabling this source');
 const current=await readArchiveSettings(c);
 if(!fs.existsSync(backup))fs.writeFileSync(backup,JSON.stringify({workspace:ws,archive:current}),{mode:0o600});
 const name=ws.name+' 会议原件归档';
 let source=(await c.query('SELECT id FROM meeting_note_sources WHERE workspace_id=$1 AND name=$2',[id,name])).rows[0];
 if(!source)source=await new MeetingNoteChannelService({query:(...args)=>c.query(...args)}).createSource({name,kind:'upload',workspaceId:id,createdBy:ws.owner_id,config:{defaults:{mode:'staged',workerHint:'laptop-worker'}}});
 await c.query("UPDATE meeting_note_sources SET config=jsonb_set(config,'{defaults}',coalesce(config->'defaults','{}'::jsonb)||$3::jsonb) WHERE id=$1 AND workspace_id=$2",[source.id,id,JSON.stringify({mode:'staged',workerHint:'laptop-worker'})]);
 await c.query("UPDATE workspaces SET settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{archivePipeline}',coalesce(settings->'archivePipeline','{}'::jsonb)||$2::jsonb),updated_at=now() WHERE id=$1",[id,JSON.stringify({domain:'public-affairs',meetingSourceId:source.id})]);
 if(current.settings.workspaces['public-affairs']!==ws.slug)await saveArchiveSettings(c,{...current.settings,workspaces:{...current.settings.workspaces,'public-affairs':ws.slug}},current.revision,ws.owner_id);
 await c.query('COMMIT');console.log(JSON.stringify({workspace:id,source:source.id}));
} catch(e){await c.query('ROLLBACK');throw e;} finally{c.release();await closePool();}
'''


def initialize_empty_state(watcher, state, target, source):
    """Start with no baseline receipts: every original in this new workspace must be considered."""
    spec = importlib.util.spec_from_file_location('public_affairs_watcher', watcher)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.inventory = lambda root: {}
    with sqlite3.connect(state / 'watch.sqlite3') as db:
        module.scan(db, target.resolve(), SimpleNamespace(source=source), state / 'extract-text', True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--workspace', required=True)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    template = BASE / 'meeting-archive-watch-99wiki/watch.py'
    if not NODE.is_file() or not template.is_file() or not (API / '.env').is_file():
        raise RuntimeError('Install from the merged main checkout with the existing watcher available')
    if subprocess.check_output(['git', 'branch', '--show-current'], cwd=REPO, text=True).strip() != 'main':
        raise RuntimeError('Merge into local main before installing runtime settings')
    if args.check:
        print('安装前置检查通过')
        return
    os.umask(0o077)
    setup = BASE / 'public-affairs-setup'
    for folder in [setup, STATE, TARGET]:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    result = subprocess.run([str(NODE), '--no-warnings', '--env-file=' + str(API / '.env'), '--import', 'tsx',
                             '--input-type=module', '-e', CONFIGURE, args.workspace, str(setup / 'before.json')],
                            cwd=API, check=True, capture_output=True, text=True)
    settings = json.loads(result.stdout)
    watcher = STATE / 'watch.py'
    if watcher.exists() and not (setup / 'watch.py.before').exists():
        shutil.copy2(watcher, setup / 'watch.py.before')
    shutil.copy2(template, watcher)
    watcher.chmod(0o700)
    extractor = STATE / 'extract-text'
    if not extractor.exists():
        extractor.symlink_to(BASE / 'meeting-archive-watch/extract-text')
    if not (STATE / 'watch.sqlite3').exists():
        initialize_empty_state(watcher, STATE, TARGET, settings['source'])
    sync = BASE / 'feishu-archive/sync.py'
    if not (setup / 'sync.py.before').exists():
        shutil.copy2(sync, setup / 'sync.py.before')
    shutil.copy2(REPO / 'onekeydeploy/feishu-archive/sync.py', sync)
    command = ['/usr/bin/python3', '-B', str(watcher), '--archive', str(TARGET), '--state', str(STATE),
               '--source', settings['source'], '--workspace', settings['workspace'], '--env-file', str(API / '.env')]
    plist = Path.home() / 'Library/LaunchAgents' / (LABEL + '.plist')
    with plist.open('wb') as stream:
        plistlib.dump(dict(Label=LABEL, ProgramArguments=command, WorkingDirectory=str(API),
                          RunAtLoad=True, StartInterval=60, Umask=0o077,
                          StandardOutPath=str(STATE / 'watch.log'), StandardErrorPath=str(STATE / 'errors.log')), stream)
    plist.chmod(0o600)
    domain = 'gui/' + str(os.getuid())
    subprocess.run(['launchctl', 'bootout', domain + '/' + LABEL], capture_output=True)
    subprocess.run(['launchctl', 'bootstrap', domain, str(plist)], check=True)
    (setup / 'installed.json').write_text(json.dumps({**settings, 'sourceDomain': 'public-affairs',
                                                    'directory': str(TARGET), 'watcher': LABEL}))
    print('公共事务线配置完成；共享原件同步、抽取、发布、每日分析任务，会议监听独立运行。')


if __name__ == '__main__':
    main()
