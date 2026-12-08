"""Restricted SSH endpoint on the Mac mini. Jobs refer only to verified archive objects."""
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import sys
import time

from sync import ARCHIVE, DOMAINS

SUPPORT = Path(__file__).resolve().parent
VERSION = 'feishu-extract-v1'
FORMATS = ('pdf','docx','pptx','md','txt')
LIMIT = 48 * 1024 * 1024


def connect(path):
    with os.fdopen(os.open(path, os.O_CREAT | os.O_RDWR, 0o600), "rb") as handle:
        os.fchmod(handle.fileno(), 0o600)
    db = sqlite3.connect(path,timeout=30,isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('''CREATE TABLE IF NOT EXISTS jobs(
      domain TEXT, sha TEXT, version TEXT, format TEXT, bytes INTEGER, state TEXT DEFAULT 'ready',
      lease TEXT UNIQUE, next_at INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0, result TEXT,
      PRIMARY KEY(domain,sha,version))''')
    return db


def enqueue(db, domain, sha, fmt, size):
    if domain not in DOMAINS or fmt not in FORMATS or not re.fullmatch('[0-9a-f]{64}',sha):
        raise ValueError('Invalid archive identity')
    db.execute('INSERT OR IGNORE INTO jobs(domain,sha,version,format,bytes) VALUES(?,?,?,?,?)',
               (domain,sha,VERSION,fmt,size))


def claim(db, now):
    db.execute('BEGIN IMMEDIATE')
    try:
        row = db.execute("""SELECT rowid,* FROM jobs WHERE state IN ('ready','leased')
            AND next_at<=? AND version=? ORDER BY next_at,rowid LIMIT 1""",(now,VERSION)).fetchone()
        if row:
            token = secrets.token_hex(24)
            db.execute("UPDATE jobs SET state='leased',lease=?,next_at=?,attempts=attempts+1 WHERE rowid=?",
                       (token,now+1800,row['rowid']))
        db.commit()
        return {**{k:row[k] for k in ('sha','format','bytes','version')},'lease':token} if row else None
    except Exception:
        db.rollback()
        raise


def finish(db, token, result):
    db.execute('BEGIN IMMEDIATE')
    try:
        row = db.execute('SELECT * FROM jobs WHERE lease=?',(token,)).fetchone()
        if not row or row['state'] not in ('leased','done'):
            db.rollback()
            return 'stale'
        text = result['text']
        points = result['points']
        if (not isinstance(text,str) or not text.strip() or result['sha'] != row['sha'] or
            result['version'] != row['version'] or result['signalTier'] not in ('low','medium','high') or
            not isinstance(result['worker'],str) or not 0 < len(result['worker']) <= 255 or
            not isinstance(points,list) or not 1 <= len(points) <= 5):
            raise ValueError('Invalid result')
        for point in points:
            if (point['unit'] not in ('slide','paragraph','page') or type(point['index']) is not int or
                point['index']<1 or not isinstance(point['text'],str) or not point['text'].strip() or
                len(point['text'])>360 or point['text'] not in text):
                raise ValueError('Invalid citation')
        payload = json.dumps({k:result[k] for k in ('text','points','sha','version','signalTier','worker')},
                             ensure_ascii=False,sort_keys=True)
        if row['state']=='done' and row['result']!=payload:
            raise ValueError('Conflicting replay')
        db.execute("UPDATE jobs SET state='done',result=? WHERE lease=? AND state='leased'",(payload,token))
        db.commit()
        return 'accepted'
    except Exception:
        db.rollback()
        raise


def serve(command):
    if command == ['ping']:
        print(VERSION)
        return
    if command == ['bundle']:
        with (SUPPORT/'worker.tar.gz').open('rb') as f:
            shutil.copyfileobj(f,sys.stdout.buffer)
        return
    db = connect(ARCHIVE/'.state/jobs.sqlite3')
    try:
        if command and command[0].startswith('bella-'):
            from bella_jobs import serve_model
            serve_model(db,command)
            return
        if command == ['claim']:
            print(json.dumps(claim(db,int(time.time()))))
            return
        if len(command)!=2 or not re.fullmatch('[0-9a-f]{48}',command[1]):
            raise ValueError('Unknown worker operation')
        action, token = command
        if action=='finish':
            data = sys.stdin.buffer.read(LIMIT+1)
            if len(data)>LIMIT:
                raise ValueError('Result is too large')
            print(finish(db,token,json.loads(data)))
        elif action=='get':
            row = db.execute("SELECT domain,sha FROM jobs WHERE lease=? AND state='leased'",(token,)).fetchone()
            if not row:
                raise ValueError('Lease unavailable')
            with (ARCHIVE/'.state/objects'/row['domain']/row['sha']).open('rb') as f:
                shutil.copyfileobj(f,sys.stdout.buffer)
        elif action=='failed':
            db.execute("""UPDATE jobs SET state=CASE WHEN attempts>=3 THEN 'failed' ELSE 'ready' END,
                next_at=?,lease=NULL WHERE lease=? AND state='leased'""",(int(time.time())+300,token))
            print('recorded')
        else:
            raise ValueError('Unknown worker operation')
    finally:
        db.close()


if __name__ == '__main__':
    os.umask(0o077)
    try:
        serve(os.environ.get('SSH_ORIGINAL_COMMAND','').split())
    except Exception:
        sys.exit('Archive request failed')
