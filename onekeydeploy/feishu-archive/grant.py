"""Append only this worker's forced-command key; leave other SSH identities untouched."""
from pathlib import Path
import argparse
import base64
import fcntl
import os
import shlex

if __name__ == '__main__':
    p=argparse.ArgumentParser()
    p.add_argument('role',choices=['mini','relay'])
    p.add_argument('key')
    a=p.parse_args()
    fields=a.key.split()
    if len(fields)!=2 or fields[0]!='ssh-ed25519' or len(base64.b64decode(fields[1],validate=True))!=51:
        raise ValueError('Expected an ed25519 public key')
    script=(Path.home()/'Library/Application Support/content-pipeline/feishu-archive/broker.py'
            if a.role=='mini' else Path.home()/'.local/lib/content-pipeline-archive/relay.py')
    if not script.is_file():
        raise FileNotFoundError(script)
    command='/usr/bin/python3 '+shlex.quote(str(script))
    entry=f'restrict,command="{command}" {fields[0]} {fields[1]} feishu-archive-worker'
    os.umask(0o077)
    auth=Path.home()/'.ssh/authorized_keys'
    auth.parent.mkdir(mode=0o700,exist_ok=True)
    with auth.open('a+') as keys:
        fcntl.flock(keys,fcntl.LOCK_EX)
        keys.seek(0)
        contents=keys.read()
        matches=[line for line in contents.splitlines() if fields[1] in line.split()]
        if matches and matches!=[entry]:
            raise RuntimeError('This public key already has different permissions')
        if not matches:
            keys.write(('\n' if contents and not contents.endswith('\n') else '')+entry+'\n')
