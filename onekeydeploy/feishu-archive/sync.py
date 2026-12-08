"""Mac mini pulls and verifies ordinary files from the two Feishu archive roots."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import unicodedata

DOMAINS = ('98wiki', '99wiki')
ARCHIVE = Path.home() / 'Archives/content-pipeline'
VM = 'root@43.156.49.59'
SSH = ['/usr/bin/ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
       '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3']


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def inventory(root):
    if not root.is_dir():
        raise FileNotFoundError(root)
    result = []
    def fail(error):
        raise error
    for parent, dirs, names in os.walk(root, onerror=fail):
        dirs[:] = [d for d in dirs if d != '.git' and not (Path(parent)/d).is_symlink()]
        for name in sorted(names):
            path = Path(parent)/name
            if name == '.DS_Store' or name.startswith('._') or not stat.S_ISREG(path.lstat().st_mode):
                continue
            result.append([str(path.relative_to(root)), digest(path), path.stat().st_size])
    return sorted(result)


def safe_path(root, relative):
    parts = relative.split('/')
    if any(part in ('', '.', '..') for part in parts) or '\x00' in relative:
        raise ValueError('Invalid archive path')
    path = root
    for part in parts:
        path = path/part
        if path.is_symlink():
            raise ValueError('Unexpected local symlink')
    return path


def sync_domain(root, domain, rows, source):
    if domain not in DOMAINS:
        raise ValueError('Unknown archive')
    state = root/'.state'
    incoming = state/'incoming'/domain
    objects = state/'objects'/domain
    view = root/domain/'feishu'
    for folder in (incoming, objects, view):
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    checked = {}
    seen = set()
    missing = []
    for path, sha, size in rows:
        safe_path(view, path)
        key = unicodedata.normalize('NFC', path).casefold()
        if key in seen or not re.fullmatch('[a-f0-9]{64}', sha) or not isinstance(size,int) or size < 0:
            raise ValueError('Ambiguous archive entry')
        seen.add(key)
        if sha not in checked:
            obj = objects/sha
            checked[sha] = obj.is_file() and not obj.is_symlink() and obj.stat().st_size == size and digest(obj) == sha
            if not checked[sha]:
                partial = safe_path(incoming, path)
                if not (partial.is_file() and partial.stat().st_size == size and digest(partial) == sha):
                    missing.append(path)
    if missing:
        subprocess.run(['/usr/bin/rsync', '-rtI', '--partial', '-0', '--files-from=-',
                        '-e', ' '.join(SSH), '--', source, str(incoming)+'/'],
                       input=b''.join(os.fsencode(p)+b'\0' for p in missing), check=True, stdout=subprocess.DEVNULL)
    db = sqlite3.connect(state/'catalog.sqlite3', timeout=30)
    try:
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('''CREATE TABLE IF NOT EXISTS originals(domain TEXT, path TEXT, sha TEXT, size INTEGER,
            PRIMARY KEY(domain,path,sha))''')
        published = 0
        for path, sha, size in rows:
            target = safe_path(view, path)
            obj = objects/sha
            if not checked[sha]:
                tmp = safe_path(incoming, path)
                if not tmp.is_file() or tmp.stat().st_size != size or digest(tmp) != sha:
                    raise ValueError('Source changed during transfer; retry on the next run')
                tmp.chmod(0o400)
                os.replace(tmp, obj)
                checked[sha] = True
            if not target.is_file() or not target.samefile(obj):
                target.parent.mkdir(parents=True, exist_ok=True)
                # A hard link and atomic rename publish a complete, verified version.
                tmp = state/'next-link'
                tmp.unlink(missing_ok=True)
                os.link(obj, tmp)
                os.replace(tmp, target)
                published += 1
            db.execute('INSERT OR IGNORE INTO originals VALUES(?,?,?,?)', (domain,path,sha,size))
        db.commit()
        return {'source_files':len(rows), 'published':published, 'downloaded_objects':len(missing)}
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--inventory', choices=DOMAINS)
    parser.add_argument('--domain', choices=DOMAINS, action='append')
    parser.add_argument('--one', action='store_true')
    args = parser.parse_args()
    if args.inventory:
        print(json.dumps(inventory(Path('/root/.openclaw/workspace')/args.inventory/'feishu')))
        return
    os.umask(0o077)
    state = ARCHIVE/'.state'
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (state/'sync.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('A sync is already running')
            return
        for domain in args.domain or DOMAINS:
            data = subprocess.run(SSH+[VM,'python3','-','--inventory',domain],
                                  input=Path(__file__).read_bytes(),stdout=subprocess.PIPE,check=True)
            rows = json.loads(data.stdout)
            if args.one:
                rows = [next(r for r in rows if r[0].lower().endswith('.pdf'))]
            result = sync_domain(ARCHIVE,domain,rows,VM+':/root/.openclaw/workspace/'+domain+'/feishu/')
            print(json.dumps({'domain':domain,**result}),flush=True)


if __name__ == '__main__':
    main()
