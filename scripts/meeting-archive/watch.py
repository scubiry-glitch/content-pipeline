"""One launchd polling cycle for new files in the local Feishu meeting archive."""
import argparse
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import shlex
import sqlite3
import subprocess
import sys
import time
import uuid
from urllib.parse import urlencode

FORMATS = {'.md', '.txt', '.docx', '.pdf', '.html', '.htm', '.jpg', '.jpeg', '.png', '.vtt', '.srt'}
MAX_BYTES = 50 * 1024 * 1024


def fail_walk(error):
    raise error


def inventory(root):
    found = {}
    for folder, dirs, names in os.walk(root, onerror=fail_walk, followlinks=False):
        dirs[:] = [d for d in dirs if not d.startswith('.') and not (Path(folder) / d).is_symlink()]
        for name in names:
            path = Path(folder) / name
            if name.startswith(('.', '~$', '.~')) or path.suffix.lower() not in FORMATS or path.is_symlink():
                continue
            try:
                stat = path.stat()
                if path.is_file():
                    found[str(path.relative_to(root))] = signature(stat)
            except FileNotFoundError:
                continue
    return found


def signature(stat):
    return f'{stat.st_dev}:{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}'


def read_snapshot(path, expected):
    # A rename or another write during the scan is deferred until the file settles.
    with open(path, 'rb', opener=lambda name, flags: os.open(name, flags | os.O_NOFOLLOW)) as stream:
        stat = os.fstat(stream.fileno())
        if signature(stat) != expected:
            raise ValueError('文件正在变化')
        if stat.st_size > MAX_BYTES:
            raise ValueError('超过上传大小限制')
        data = stream.read(MAX_BYTES + 1)
        if signature(os.fstat(stream.fileno())) != expected or signature(path.stat()) != expected:
            raise ValueError('文件正在变化')
    return data


def upload_content(path, data, extractor):
    ext = path.suffix.lower()
    if ext == '.docx':
        return path.name, data
    if ext in {'.jpg', '.jpeg', '.png', '.pdf'}:
        command = [str(extractor), 'pdf' if ext == '.pdf' else 'image']
        text = subprocess.run(command, input=data, capture_output=True, check=True, timeout=240).stdout
    elif ext in {'.html', '.htm'}:
        command = ['/usr/bin/textutil', '-convert', 'txt', '-format', 'html', '-encoding', 'UTF-8', '-noload', '-stdin', '-stdout']
        text = subprocess.run(command, input=data, capture_output=True, check=True, timeout=60).stdout
    else:
        encoding = 'utf-16' if data.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'
        try:
            text = data.decode(encoding).encode('utf-8')
        except UnicodeDecodeError:
            text = data.decode('gb18030').encode('utf-8')
        if text.strip() and b'\x00' not in text:
            return path.name, text
        raise ValueError('文件没有可读文本')
    if not text.strip():
        raise ValueError('没有提取到会议文字')
    return path.name + '.txt', text


class MeetingsAPI:
    def __init__(self, port, key, source):
        self.port, self.key, self.source = port, key, source

    def request(self, method, path, data=None, mime=None):
        headers = {'X-API-Key': self.key}
        if mime:
            headers['Content-Type'] = mime
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=90)
        try:
            connection.request(method, '/api/v1/meeting-notes' + path, data, headers)
            response = connection.getresponse()
            if response.status // 100 != 2:
                raise RuntimeError(f'{method} {path.split("?")[0]} 返回 HTTP {response.status}')
            return json.loads(response.read())
        finally:
            connection.close()

    def upload(self, name, data, analyze):
        boundary = uuid.uuid4().hex
        parts = []
        fields = {'sourceId': self.source, 'mode': 'auto', 'autoParse': str(analyze).lower()}
        for field, value in fields.items():
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\n{value}\r\n'.encode())
        safe_name = name.replace('\\', '_').replace('"', '_').replace('\r', '_').replace('\n', '_')
        parts.extend([f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{safe_name}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode(),
                      data, f'\r\n--{boundary}--\r\n'.encode()])
        return self.request('POST', '/sources/upload-task', b''.join(parts), f'multipart/form-data; boundary={boundary}')

    def submit(self, name, data, recover):
        if recover:
            # A previous request may have queued a run before its response was lost.
            result = self.upload(name, data, False)
            ids = result['import']['assetIds']
            if not ids:
                raise ValueError('未找到本次上传的素材')
            query = urlencode({'scopeKind': 'meeting', 'scopeId': ids[0], 'axis': 'all', 'limit': 1})
            prior = self.request('GET', '/runs?' + query)['items']
            if prior:
                return ids[0], prior[0]['id']
        result = self.upload(name, data, True)
        if result.get('duplicateOf'):
            return result['duplicateOf'], None
        if result.get('runs'):
            run = result['runs'][0]
            return run['assetId'], run['id']
        raise ValueError('接口未返回分析任务或已有会议')


def scan(db, root, api, extractor, initialize=False):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS config(root TEXT PRIMARY KEY, source TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, signature TEXT NOT NULL,
            done INTEGER NOT NULL, attempts INTEGER DEFAULT 0, retry_at INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS receipts(digest TEXT PRIMARY KEY, original_path TEXT NOT NULL,
            meeting_id TEXT, run_id TEXT, baseline INTEGER NOT NULL);
    """)
    config = db.execute('SELECT root,source FROM config').fetchone()
    if config and config != (str(root), api.source):
        raise ValueError('监听目录或来源与已有记录不一致')
    if not config and not initialize:
        raise ValueError('缺少初始清单，请先初始化')
    snapshot = inventory(root)
    if not config:
        with db:
            for rel, sig in snapshot.items():
                digest = hashlib.sha256(read_snapshot(root / rel, sig)).hexdigest()
                db.execute('INSERT INTO files(path,signature,done) VALUES(?,?,1)', (rel, sig))
                db.execute('INSERT OR IGNORE INTO receipts VALUES(?,?,NULL,NULL,1)', (digest, rel))
            db.execute('INSERT INTO config VALUES(?,?)', (str(root), api.source))
        print(f'已建立基线：{len(snapshot)} 份现有资料', flush=True)
        return
    if initialize:
        return

    previous = dict((row[0], row[1:]) for row in db.execute('SELECT path,signature,done,attempts,retry_at FROM files'))
    with db:
        db.executemany('DELETE FROM files WHERE path=?', ((p,) for p in previous.keys() - snapshot.keys()))
    for rel, sig in sorted(snapshot.items()):
        row = previous.get(rel)
        if row and row[1]:
            continue
        if not row or row[0] != sig:
            with db:
                db.execute('INSERT OR REPLACE INTO files(path,signature,done) VALUES(?,?,0)', (rel, sig))
            continue
        attempts, retry_at = row[2:]
        if retry_at > time.time():
            continue
        try:
            path = root / rel
            data = read_snapshot(path, sig)
            digest = hashlib.sha256(data).hexdigest()
            if not db.execute('SELECT 1 FROM receipts WHERE digest=?', (digest,)).fetchone():
                name, payload = upload_content(path, data, extractor)
                # Persist intent before issuing an HTTP request, including on the first attempt.
                with db:
                    db.execute('UPDATE files SET attempts=attempts+1 WHERE path=?', (rel,))
                meeting, run = api.submit(name, payload, recover=attempts > 0)
                with db:
                    db.execute('INSERT INTO receipts VALUES(?,?,?,?,0)', (digest, rel, meeting, run))
                print(f'已接收 {rel}  meeting={meeting} run={run or "已有分析"}', flush=True)
            with db:
                db.execute('UPDATE files SET done=1 WHERE path=?', (rel,))
        except (OSError, ValueError, RuntimeError, http.client.HTTPException, subprocess.SubprocessError, KeyError, IndexError) as error:
            delay = min(3600, 60 * 2 ** min(attempts, 6))
            with db:
                db.execute('UPDATE files SET retry_at=? WHERE path=?', (int(time.time()) + delay, rel))
            print(f'待重试 {rel}：{error}', file=sys.stderr, flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--archive', required=True, type=Path)
    parser.add_argument('--state', required=True, type=Path)
    parser.add_argument('--source', required=True)
    parser.add_argument('--env-file', required=True, type=Path)
    parser.add_argument('--initialize', action='store_true')
    args = parser.parse_args()
    settings = {}
    for line in args.env_file.read_text().splitlines():
        key, sep, value = line.strip().partition('=')
        if sep and key in {'ADMIN_API_KEY', 'PORT'}:
            settings[key] = ''.join(shlex.split(value, comments=True))
    api = MeetingsAPI(int(settings['PORT']), settings['ADMIN_API_KEY'], args.source)
    args.state.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (args.state / 'scan.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        db = sqlite3.connect(args.state / 'watch.sqlite3')
        try:
            scan(db, args.archive.resolve(strict=True), api, args.state / 'extract-text', args.initialize)
        finally:
            db.close()


if __name__ == '__main__':
    main()
