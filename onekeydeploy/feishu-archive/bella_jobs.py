"""Mac mini grants single-use Bella calls for explicitly approved, currently public evidence."""
import datetime
import json
import re
import secrets
import subprocess

from broker import SUPPORT, VERSION

PROMPT_VERSION = 'archive-cited-summary-v1'


def setup(db):
    db.execute('''CREATE TABLE IF NOT EXISTS bella_jobs(
        workspace TEXT,domain TEXT,sha TEXT,version TEXT,prompt TEXT,state TEXT,lease TEXT UNIQUE,
        issued TEXT,result TEXT,PRIMARY KEY(workspace,domain,sha,version,prompt))''')


def public_now(permit):
    cfg = json.loads((SUPPORT/'local-db.json').read_text())
    p = subprocess.run([cfg['node'],'--env-file='+cfg['env'],str(SUPPORT/'public-check.cjs')],
                       input=json.dumps(permit).encode(),stdout=subprocess.PIPE,check=True,timeout=15)
    return json.loads(p.stdout).get('public') is True


def claim_model(db, permits, check=public_now):
    setup(db)
    if not isinstance(permits, list) or len(permits) > 3:
        raise ValueError('Pilot allows up to three confirmed files')
    for permit in permits:
        if (permit.get('workspace'), permit.get('domain')) != ('default', '98wiki'):
            continue
        ws,domain,sha = (permit[k] for k in ('workspace','domain','sha'))
        if not re.fullmatch('[a-f0-9]{64}',sha): raise ValueError('Bad approved hash')
        key=(ws,domain,sha,VERSION,PROMPT_VERSION)
        if db.execute('SELECT 1 FROM bella_jobs WHERE (workspace,domain,sha,version,prompt)=(?,?,?,?,?)',key).fetchone():
            continue
        row=db.execute("""SELECT j.result FROM jobs j JOIN decisions d USING(domain,sha) WHERE
            j.domain=? AND j.sha=? AND j.version=? AND j.state='done' AND
            d.workspace=? AND d.confidentiality='public'""",(domain,sha,VERSION,ws)).fetchone()
        if not row or not check(permit): continue
        points=json.loads(row[0])['points']
        token=secrets.token_hex(24)
        # Reserve before dispatch. Lost terminal acknowledgements can be replayed without another model call.
        if db.execute('INSERT OR IGNORE INTO bella_jobs VALUES(?,?,?,?,?,\'issued\',?,?,NULL)',
                      (*key,token,datetime.datetime.now(datetime.timezone.utc).isoformat())).rowcount:
            return {'lease':token,'points':[p['text'] for p in points],'promptVersion':PROMPT_VERSION}
    return None


def complete_model(db,token,response):
    row=db.execute('SELECT * FROM bella_jobs WHERE lease=?',(token,)).fetchone()
    if not row or row['state'] not in ('issued','done'):return 'stale'
    n=len(json.loads(db.execute('SELECT result FROM jobs WHERE (domain,sha,version)=(?,?,?)',
                               (row['domain'],row['sha'],row['version'])).fetchone()[0])['points'])
    cites=response.get('citations')
    if (response.get('gateway')!='Bella' or response.get('promptVersion')!=PROMPT_VERSION or
        not isinstance(response.get('summary'),str) or not 0<len(response['summary'].strip())<=2000 or
        not isinstance(response.get('model'),str) or response['model'].lower() != 'glm-5.3-flash' or
        not isinstance(cites,list) or not cites or any(type(i)!=int or not 1<=i<=n for i in cites)):
        raise ValueError('Invalid Bella result')
    payload=json.dumps({k:response[k] for k in ('gateway','model','promptVersion','summary','citations')},
                       sort_keys=True,ensure_ascii=False)
    updated=db.execute("UPDATE bella_jobs SET state='done',result=? WHERE lease=? AND state='issued'",(payload,token))
    if not updated.rowcount and db.execute('SELECT result FROM bella_jobs WHERE lease=?',(token,)).fetchone()[0]!=payload:
        raise ValueError('Conflicting Bella replay')
    return 'accepted'


def serve_model(db,commands):
    setup(db)
    if commands==['bella-claim']:
        path=SUPPORT/'bella-permits.json'
        print(json.dumps(claim_model(db,json.loads(path.read_text())) if path.exists() else None,ensure_ascii=False))
        return
    if len(commands)!=2 or not re.fullmatch('[0-9a-f]{48}',commands[1]): raise ValueError('Invalid request')
    if commands[0]=='bella-failed':
        db.execute("UPDATE bella_jobs SET state='failed' WHERE lease=? AND state='issued'",(commands[1],))
        print('recorded')
    elif commands[0]=='bella-finish':
        import sys
        raw=sys.stdin.buffer.read(32769)
        if len(raw)>32768:raise ValueError('Invalid result size')
        print(complete_model(db,commands[1],json.loads(raw)))
    else:
        raise ValueError('Unknown operation')
