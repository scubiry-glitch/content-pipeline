"""Publish laptop results under the Mac mini's confirmed workspace decisions."""
import json
import os
from pathlib import Path
import subprocess
import sys

from broker import ARCHIVE, SUPPORT, connect
from bella_jobs import setup as model_tables
from manage import admissions, catalog, held, populate
from sync import digest


def publish_one(db, row, path, command):
    domain, sha, version, fmt, workspace, level = row
    identity = (domain, sha, version, path)
    lookup = 'WHERE (domain,sha,version,path)=(?,?,?,?)'
    published = db.execute('SELECT 1 FROM publications ' + lookup, identity).fetchone()
    model = db.execute("""SELECT result FROM bella_jobs
        WHERE (workspace,domain,sha,version)=(?,?,?,?) AND state='done'""",
                       (workspace, domain, sha, version)).fetchone()
    if published and (not model or db.execute(
            'SELECT 1 FROM model_publications ' + lookup, identity).fetchone()):
        return False
    if digest(ARCHIVE/'.state/objects'/domain/sha) != sha:
        raise ValueError('Original hash changed')

    raw = db.execute('SELECT result FROM jobs WHERE (domain,sha,version)=(?,?,?)',
                     (domain, sha, version)).fetchone()[0]
    payload = dict(json.loads(raw), domain=domain, path=path, workspace=workspace,
                   confidentiality=level, format=fmt)
    if model:
        payload['bella'] = json.loads(model[0])
    run = subprocess.run(command, input=json.dumps(payload, ensure_ascii=False).encode(),
                         stdout=subprocess.PIPE, timeout=90, check=True)
    result = json.loads(run.stdout)
    db.execute('INSERT OR IGNORE INTO publications VALUES(?,?,?,?,?,?)',
               (*identity, result['assetId'], result['receiptId']))
    if model:
        db.execute('INSERT OR IGNORE INTO model_publications VALUES(?,?,?,?)', identity)
    return True


def publish(node, envfile, enroll):
    db = admissions(connect(ARCHIVE/'.state/jobs.sqlite3'))
    cat = catalog()
    try:
        model_tables(db)
        if enroll:
            populate(db)
        db.execute("""CREATE TABLE IF NOT EXISTS publications(domain TEXT,sha TEXT,version TEXT,path TEXT,
            asset TEXT, receipt TEXT, PRIMARY KEY(domain,sha,version,path))""")
        db.execute("""CREATE TABLE IF NOT EXISTS model_publications(domain TEXT,sha TEXT,version TEXT,path TEXT,
            PRIMARY KEY(domain,sha,version,path))""")
        holds = held()
        saved = errors = 0
        command = [node, '--env-file='+envfile, str(SUPPORT/'write-result.cjs')]
        for row in db.execute("""SELECT j.domain,j.sha,j.version,j.format,d.workspace,d.confidentiality
                FROM jobs j JOIN decisions d USING(domain,sha) WHERE j.state='done' ORDER BY j.rowid"""):
            if row['sha'] in holds:
                continue
            paths = cat.execute('SELECT path FROM originals WHERE domain=? AND sha=?', (row['domain'], row['sha']))
            for path, in paths:
                if Path(path).suffix.lower() != '.' + row['format']:
                    continue
                try:
                    saved += publish_one(db, row, path, command)
                except (ValueError, KeyError, OSError, subprocess.SubprocessError):
                    errors += 1
        print('published', saved, 'errors', errors)
        return errors == 0
    finally:
        cat.close()
        db.close()


if __name__ == '__main__':
    os.umask(0o077)
    sys.exit(0 if publish(sys.argv[1], sys.argv[2], (SUPPORT/'auto-enroll').exists()) else 1)
