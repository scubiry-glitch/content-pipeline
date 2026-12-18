"""Audit Mini HTTP snapshots. With --apply, park only verified idle predecessors."""
import argparse
import os
from pathlib import Path
import plistlib
import re
import subprocess
import time
from typing import NamedTuple
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler

AGENTS = Path.home() / 'Library/LaunchAgents'
RELEASES = Path.home() / 'Library/Application Support/content-pipeline/releases'
ARCHIVE = RELEASES.parent / 'parked-http'
PREFIX = 'com.oz.pipeline-http-'
WEB = 'com.oz.pipeline-webapp-static'
DOMAIN = f'gui/{os.getuid()}'
FLAGS = dict(HOST='127.0.0.1', MN_API_ONLY='true', CEO_API_ONLY='true',
             DISPATCH_DISABLED='true', DIRECTORY_WATCHER_ENABLED='false')


class Replica(NamedTuple):
    path: Path
    tag: str
    port: int
    created: float
    raw: bytes


def ctl(*args, check=True):
    return subprocess.run(['/bin/launchctl', *args], check=check, text=True,
                          capture_output=True, timeout=15)


def identify(path, data):
    tag = path.stem[len(PREFIX):]
    if (not path.stem.startswith(PREFIX) or data.get('Label') != path.stem
            or not re.fullmatch(r'[a-zA-Z0-9_-]+', tag)):
        return None
    env = data.get('EnvironmentVariables', {})
    args = data.get('ProgramArguments', [])
    port = str(env.get('PORT', ''))
    if (not all(env.get(k) == v for k, v in FLAGS.items()) or env.get('MN_WORKER_ONLY') == 'true'
            or not port.isdigit() or not 3075 < int(port) < 65536
            or args[-3:] != ['exec', 'tsx', str(RELEASES / tag / 'api/http-src/server.ts')]):
        return None
    return tag, int(port)


def inventory():
    entries = []
    for path in AGENTS.glob(PREFIX + '*.plist'):
        if path.is_symlink():
            continue
        raw = path.read_bytes()
        match = identify(path, plistlib.loads(raw))
        if match:
            entries.append(Replica(path, *match, path.stat().st_ctime, raw))
    return entries


def candidates(entries, live, previous):
    ports = {r.port: r.created for r in entries}
    if len(ports) != len(entries) or live == previous or live not in ports or previous not in ports:
        raise RuntimeError('ambiguous active or rollback release')
    # A concurrent publisher may already have staged a newer release.
    return [r for r in entries if r.port < min(live, previous)
            and r.created < ports[live]]


def origin(path):
    data = plistlib.loads(path.read_bytes())
    address = data['EnvironmentVariables']['API_ORIGIN']
    match = re.fullmatch(r'http://127\.0\.0\.1:(\d+)', address)
    if data['Label'] != WEB or not match:
        raise RuntimeError('unknown proxy')
    return int(match[1])


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def live_pair():
    web = AGENTS / (WEB + '.plist')
    port = origin(web)
    state = ctl('print', f'{DOMAIN}/{WEB}').stdout
    if (time.time() - web.stat().st_ctime < 120 or 'state = running' not in state
            or not re.search(rf'(?m)^\s*API_ORIGIN => http://127\.0\.0\.1:{port}$', state)):
        raise RuntimeError('proxy changing or too recent')
    entries = inventory()
    active, = [r for r in entries if r.port == port]
    previous = origin(RELEASES / active.tag / 'webapp-before.plist')
    candidates(entries, port, previous)
    client = build_opener(ProxyHandler({}), NoRedirect())
    # Unlike /health, this route waits for the startup database check.
    ready = '/api/v1/meeting-notes/health'
    for p, endpoint in [(port, ready), (previous, ready), (8080, ready), (8080, '/')]:
        with client.open(f'http://127.0.0.1:{p}{endpoint}', timeout=3) as result:
            if result.status != 200 or result.url != f'http://127.0.0.1:{p}{endpoint}':
                raise RuntimeError('unhealthy release')
    return port, previous


def idle_job(entry):
    job = ctl('print', f'{DOMAIN}/{entry.path.stem}', check=False)
    sockets = subprocess.run(['/usr/sbin/lsof', '-nP', '-iTCP:' + str(entry.port), '-FnT'],
                             capture_output=True, text=True, timeout=10)
    if sockets.stderr:
        return None
    if job.returncode:
        if ('Could not find service' in job.stderr and sockets.returncode == 1 and not sockets.stdout):
            return 'unloaded'
        return None
    expected = dict(FLAGS, PORT=str(entry.port))
    lines = {line.strip() for line in job.stdout.splitlines()}
    if ('state = running' not in lines or str(RELEASES / entry.tag / 'api/http-src/server.ts') not in lines
            or 'MN_WORKER_ONLY => true' in lines or not all(f'{k} => {v}' in lines for k, v in expected.items())):
        return None
    names = [s for s in sockets.stdout.splitlines() if s.startswith('n')]
    states = [s for s in sockets.stdout.splitlines() if s.startswith('TST=')]
    if (sockets.returncode == 0 and names == [f'n127.0.0.1:{entry.port}'] and states == ['TST=LISTEN']):
        return 'running'
    return None


def park(entry, pair):
    if entry.port >= min(pair):
        return
    status = idle_job(entry)
    if status is None:
        return
    if live_pair() != pair or entry.path.read_bytes() != entry.raw:
        raise RuntimeError('release changed during sweep')
    ARCHIVE.mkdir(mode=0o700, exist_ok=True)
    target = ARCHIVE / entry.path.name
    if target.exists() or target.is_symlink() or idle_job(entry) != status:
        return
    # Preserve even the oldest plist, which may have no copy in its release.
    if status == 'running':
        ctl('bootout', f'{DOMAIN}/{entry.path.stem}')
    if entry.path.read_bytes() != entry.raw:
        raise RuntimeError('plist changed, left in place')
    entry.path.rename(target)
    print(f'parked {entry.port} ({status})')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    pair = live_pair()
    old = sorted(candidates(inventory(), *pair), key=lambda r: r.port)
    print(f'live={pair[0]} rollback={pair[1]} older={len(old)}')
    for entry in old:
        if args.apply:
            park(entry, pair)
        else:
            print(entry.port, idle_job(entry) or 'skip')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as err:
        # Never log a raw plist or a launchctl environment on failure.
        raise SystemExit(f'no further cleanup: {err if isinstance(err, RuntimeError) else type(err).__name__}') from None
