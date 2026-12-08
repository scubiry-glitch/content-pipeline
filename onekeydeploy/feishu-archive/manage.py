"""Operate the private queue on the mini. Workspace decisions never come from the laptop."""
import argparse
import json
import os
from pathlib import Path
import sqlite3

from broker import ARCHIVE, DOMAINS, FORMATS, SUPPORT, VERSION, connect, enqueue


def catalog():
    return sqlite3.connect((ARCHIVE/'.state/catalog.sqlite3').as_uri()+'?mode=ro',uri=True)


def admissions(db):
    db.execute('''CREATE TABLE IF NOT EXISTS decisions(
      domain TEXT, sha TEXT, workspace TEXT NOT NULL, confidentiality TEXT NOT NULL,
      PRIMARY KEY(domain,sha))''')
    return db


def held():
    path = SUPPORT/'meeting-holds.json'
    values = json.loads(path.read_text())
    if not isinstance(values,list) or len(values)!=69 or len(set(values))!=69:
        raise ValueError('Expected the confirmed meeting hold list')
    return set(values)


def populate(db, limit=None):
    holds = held()
    n = 0
    cat = catalog()
    try:
        for domain, sha, path, size in cat.execute('SELECT domain,sha,path,size FROM originals ORDER BY rowid'):
            fmt = Path(path).suffix.lower()[1:]
            if sha in holds or fmt not in FORMATS:
                continue
            if limit is not None and (domain,sha) not in limit:
                continue
            prev=db.total_changes
            enqueue(db,domain,sha,fmt,size)
            n+=int(db.total_changes!=prev)
    finally:
        cat.close()
    return n


def decide(db, domain, sha, ws, level):
    if sha in held(): raise ValueError('Meeting on hold')
    cat=catalog()
    try:
        if not cat.execute('SELECT 1 FROM originals WHERE domain=? AND sha=?',(domain,sha)).fetchone():
            raise ValueError('Original has not been verified')
    finally:
        cat.close()
    old=db.execute('SELECT workspace,confidentiality FROM decisions WHERE domain=? AND sha=?',(domain,sha)).fetchone()
    if old and tuple(old)!=(ws,level):raise ValueError('Existing decision differs; review existing publication first')
    db.execute('INSERT OR IGNORE INTO decisions VALUES(?,?,?,?)',(domain,sha,ws,level))


if __name__ == '__main__':
    os.umask(0o077)
    p=argparse.ArgumentParser()
    sub=p.add_subparsers(dest='action',required=True)
    sub.add_parser('populate')
    sub.add_parser('status')
    one=sub.add_parser('enqueue')
    auth=sub.add_parser('classify')
    for cmd in (one,auth):
        cmd.add_argument('domain',choices=DOMAINS)
        cmd.add_argument('sha')
    auth.add_argument('workspace',choices=['default','99wiki'])
    auth.add_argument('confidentiality',choices=['public','internal','secret'])
    a=p.parse_args()
    db=admissions(connect(ARCHIVE/'.state/jobs.sqlite3'))
    try:
        if a.action=='classify':
            decide(db,a.domain,a.sha,a.workspace,a.confidentiality)
        elif a.action=='status':
            print([tuple(row) for row in db.execute('SELECT state,count(*) FROM jobs GROUP BY state')])
        else:
            print('enqueued',populate(db,{(a.domain,a.sha)} if a.action=='enqueue' else None))
    finally:
        db.close()
