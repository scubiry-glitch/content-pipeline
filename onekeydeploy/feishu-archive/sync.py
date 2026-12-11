"""Mac mini pulls and verifies ordinary files from the vm46 archive roots (feishu, projects, wechat)."""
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

DOMAINS = ('98wiki', '99wiki', 'public-affairs')
# 与 vm46 archive-ingest.mjs 的 ROOTS 一致（ADR-006 P6.1）；98wiki 没有 wechat
CHANNELS = {'98wiki': ('feishu', 'projects'), '99wiki': ('feishu', 'wechat', 'projects'), 'public-affairs': ('feishu', 'wechat', 'projects')}
# feishu 来源保持原行为（同步全部普通文件）；新增来源照 vm46 walk() 只收文档
DOC_EXTENSIONS = ('.md', '.txt', '.docx', '.pptx', '.pdf')
SKIP_DIRS = {'.git', '.obsidian', 'node_modules', 'dist', 'backups', '_drafts'}
SKIP_NAMES = re.compile(r'^(INDEX|README|CONTEXT|AGENTS)$', re.I)
MAX_FILE_BYTES = 104857600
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


def wanted_document(name, size):
    stem, ext = os.path.splitext(name)
    return ext.lower() in DOC_EXTENSIONS and not SKIP_NAMES.match(stem) and size <= MAX_FILE_BYTES


def inventory(root, documents_only=False):
    if not root.is_dir():
        raise FileNotFoundError(root)
    result = []
    def fail(error):
        raise error
    for parent, dirs, names in os.walk(root, onerror=fail):
        dirs[:] = [d for d in dirs if d != '.git' and not (Path(parent)/d).is_symlink()
                   and not (documents_only and (d in SKIP_DIRS or d.startswith('.')))]
        for name in sorted(names):
            path = Path(parent)/name
            if name == '.DS_Store' or name.startswith('._') or not stat.S_ISREG(path.lstat().st_mode):
                continue
            if documents_only and not wanted_document(name, path.lstat().st_size):
                continue
            result.append([str(path.relative_to(root)), digest(path), path.stat().st_size])
    return sorted(result)


def open_catalog(state):
    """originals 带来源（channel）。旧清单没有这一列时原地迁移，原有行都是 feishu。"""
    db = sqlite3.connect(state/'catalog.sqlite3', timeout=30)
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('''CREATE TABLE IF NOT EXISTS originals(domain TEXT, path TEXT, sha TEXT, size INTEGER,
        channel TEXT NOT NULL DEFAULT 'feishu', PRIMARY KEY(domain,channel,path,sha))''')
    cols = [r[1] for r in db.execute('PRAGMA table_info(originals)')]
    if 'channel' not in cols:
        with db:
            db.execute('''CREATE TABLE originals_v2(domain TEXT, path TEXT, sha TEXT, size INTEGER,
                channel TEXT NOT NULL DEFAULT 'feishu', PRIMARY KEY(domain,channel,path,sha))''')
            db.execute("INSERT INTO originals_v2(domain,path,sha,size,channel) SELECT domain,path,sha,size,'feishu' FROM originals")
            db.execute('DROP TABLE originals')
            db.execute('ALTER TABLE originals_v2 RENAME TO originals')
    return db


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


def sync_domain(root, domain, rows, source, channel='feishu'):
    if domain not in DOMAINS or channel not in CHANNELS[domain]:
        raise ValueError('Unknown archive')
    state = root/'.state'
    # feishu 沿用原暂存目录，新来源各自一个，避免不同来源的同名相对路径互相覆盖
    incoming = state/'incoming'/domain if channel == 'feishu' else state/'incoming'/domain/('.'+channel)
    objects = state/'objects'/domain
    view = root/domain/channel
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
    db = open_catalog(state)
    try:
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
            db.execute('INSERT OR IGNORE INTO originals(domain,path,sha,size,channel) VALUES(?,?,?,?,?)',
                       (domain,path,sha,size,channel))
        db.commit()
        return {'channel':channel, 'source_files':len(rows), 'published':published, 'downloaded_objects':len(missing)}
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--inventory', choices=DOMAINS)
    parser.add_argument('--channel', default='feishu', choices=('feishu', 'wechat', 'projects'))
    parser.add_argument('--domain', choices=DOMAINS, action='append')
    parser.add_argument('--only-channel', choices=('feishu', 'wechat', 'projects'), action='append')
    parser.add_argument('--one', action='store_true')
    args = parser.parse_args()
    if args.inventory:
        if args.channel not in CHANNELS[args.inventory]:
            raise ValueError('Unknown archive')
        root = Path('/root/.openclaw/workspace')/args.inventory/args.channel
        print(json.dumps(inventory(root, documents_only=args.channel != 'feishu')))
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
            for channel in CHANNELS[domain]:
                if args.only_channel and channel not in args.only_channel:
                    continue
                data = subprocess.run(SSH+[VM,'python3','-','--inventory',domain,'--channel',channel],
                                      input=Path(__file__).read_bytes(),stdout=subprocess.PIPE,check=True)
                rows = json.loads(data.stdout)
                if args.one:
                    rows = [next(r for r in rows if r[0].lower().endswith('.pdf'))]
                source = VM+':/root/.openclaw/workspace/'+domain+'/'+channel+'/'
                result = sync_domain(ARCHIVE,domain,rows,source,channel)
                print(json.dumps({'domain':domain,**result}),flush=True)


if __name__ == '__main__':
    main()
