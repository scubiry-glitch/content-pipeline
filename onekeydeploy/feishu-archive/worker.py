"""One launchd cycle on the laptop: claim, verify, extract locally and submit."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile

BASE = Path(__file__).resolve().parent


def remote(*args, **kwargs):
    return subprocess.run(['/usr/bin/ssh','-F',str(BASE/'ssh.conf'),'-T','archive-mini',*args],
                          check=True,timeout=600,**kwargs)


def save_pending(data, name='pending.json'):
    pending = BASE/name
    tmp = pending.with_suffix('.new')
    with tmp.open('w') as f:
        json.dump(data,f,ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(pending)


def deliver(name='pending.json', action='finish'):
    pending = BASE/name
    if pending.exists():
        saved = json.loads(pending.read_bytes())
        response = remote(action,saved['lease'],input=json.dumps(saved['result'],ensure_ascii=False).encode(),
                          stdout=subprocess.PIPE).stdout.strip()
        if response not in (b'accepted',b'stale'):
            raise RuntimeError('Unconfirmed result')
        pending.unlink()
        print('result',response.decode(),flush=True)


def model_cycle():
    cfg=BASE/'bella.json'
    if not cfg.exists():
        return
    from bella import load_config, summarize
    config = load_config(cfg)
    deliver('bella-pending.json','bella-finish')
    for _ in range(3):
        job=json.loads(remote('bella-claim',stdout=subprocess.PIPE).stdout)
        if not job:
            return
        try:
            response=summarize(job['points'], config)
        except (RuntimeError,ValueError,OSError,KeyError,subprocess.TimeoutExpired):
            remote('bella-failed',job['lease'],stdout=subprocess.DEVNULL)
            print('Bella request failed',flush=True)
            continue
        response['promptVersion']=job['promptVersion']
        save_pending({'lease':job['lease'],'result':response},'bella-pending.json')
        deliver('bella-pending.json','bella-finish')


def cycle(node):
    deliver()
    for _ in range(8):
        job = json.loads(remote('claim',stdout=subprocess.PIPE).stdout)
        if not job:
            break
        with tempfile.TemporaryFile() as document:
            remote('get',job['lease'],stdout=document)
            document.seek(0)
            digest = hashlib.sha256()
            for chunk in iter(lambda:document.read(1024*1024),b''):
                digest.update(chunk)
            if document.tell()!=job['bytes'] or digest.hexdigest()!=job['sha']:
                raise RuntimeError('File integrity check failed')
            document.seek(0)
            try:
                proc = subprocess.run([node,str(BASE/'parse.cjs'),job['format']],stdin=document,
                                      stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True,timeout=300)
                result = json.loads(proc.stdout)
            except (ValueError,subprocess.CalledProcessError,subprocess.TimeoutExpired):
                remote('failed',job['lease'],stdout=subprocess.DEVNULL)
                print('extraction failed',job['format'],flush=True)
                continue
        result.update(sha=job['sha'],version='feishu-extract-v1',worker=socket.gethostname())
        save_pending({'lease':job['lease'],'result':result})
        deliver()


if __name__=='__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('node')
    args = parser.parse_args()
    os.environ['PATH'] = str(Path(args.node).resolve().parent) + os.pathsep + os.environ.get('PATH', '')
    with (BASE/'worker.lock').open('a') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit(0)
        failure = False
        try:
            cycle(args.node)
        except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError):
            print('Extraction cycle incomplete', file=sys.stderr)
            failure = True
        try:
            model_cycle()
        except (RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError):
            print('Bella cycle incomplete', file=sys.stderr)
            failure = True
        sys.exit(int(failure))
