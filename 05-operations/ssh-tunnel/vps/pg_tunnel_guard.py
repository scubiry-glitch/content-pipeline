#!/usr/bin/env python3
"""北京单用途 PG 反向隧道。systemd 默认只观察，REPAIR=1 才允许恢复。"""
import fcntl
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import sys
import time

PROC = Path('/proc')
MASTER = Path('/run/sshd.pid')
RUNTIME = Path('/run/pg-tunnel-15432')
LISTEN = '127.0.0.1:15432'
FAILURES = 4
MIN_PROGRESS = 4096
COOLDOWN = 300
LIMIT = 3


class Unsafe(Exception):
    """无法证明是指定会话或已恢复，禁止发信号。"""


def require(condition):
    if not condition:
        raise Unsafe()


def ss(options):
    return subprocess.run(['/usr/bin/ss', options], check=True, timeout=2, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout


def field(line, key):
    matches = re.findall(r'\b' + key + r':(\d+)\b', line)
    require(len(matches) == 1)
    return int(matches[0])


def owners(line):
    return re.findall(r'\bpid=(\d+),', line)


def process_start(pid):
    leaf = PROC / pid
    master = int(MASTER.read_text())
    # root 直接登录的专用转发。拒绝主进程、其他用户、交互式及有子任务的会话。
    require(master > 1 and int(pid) != master)
    require(os.readlink(leaf / 'exe') == '/usr/sbin/sshd')
    title = (leaf / 'cmdline').read_bytes().rstrip(b'\x00 ').strip()
    require(title in (b'sshd: root', b'sshd: root@notty'))
    require(list((leaf / 'task').iterdir()) == [leaf / 'task' / pid])
    require(not (leaf / 'task' / pid / 'children').read_text().strip())
    fields = (leaf / 'stat').read_text().split()
    require(len(fields) >= 22 and fields[1] == '(sshd)' and int(fields[3]) == master)
    return int(fields[21])


def snapshot():
    # ss 只在内存中解析，不打印地址、其他进程、命令行或 sshd 日志。
    listeners = ss('-HlnpeO').splitlines()
    target = [row for row in listeners if row.lstrip().startswith('tcp') and row.split()[4].endswith(':15432')]
    require(len(target) == 1 and target[0].split()[4] == LISTEN)
    row = target[0]
    pids = owners(row)
    require(len(pids) == 1 and 'users:(("sshd",pid=' in row)
    pid = pids[0]
    require([line for line in listeners if pid in owners(line)] == [row])
    start = process_start(pid)

    # 含 TCP_INFO 的单行输出。除 SSH 传输连接和 15432 的本地客户端外不允许其他连接。
    flows = []
    listener_seen = False
    for line in ss('-HantpieO').splitlines():
        if pid not in owners(line):
            continue
        state, _, _, local, peer, *_ = line.split()
        if local == LISTEN:
            if state == 'LISTEN':
                require(not listener_seen and field(line, 'ino') == field(row, 'ino') and owners(line) == pids)
                listener_seen = True
            else:
                require(peer.startswith('127.0.0.1:'))
            continue
        require(state == 'ESTAB' and local.endswith(':22'))
        flows.append(line)
    require(listener_seen and len(flows) == 1)
    flow = flows[0]
    identity = f"{pid} {start} {field(row, 'ino')} {field(flow, 'ino')}"
    return identity, field(flow, 'bytes_acked'), field(flow, 'bytes_received')


def probe():
    # PostgreSQL SSLRequest，不发送用户、库名、密码或 SQL。
    try:
        with socket.create_connection(('127.0.0.1', 15432), timeout=2) as conn:
            conn.sendall(bytes.fromhex('0000000804d2162f'))
            conn.settimeout(8)
            try:
                reply = conn.recv(1)
            except socket.timeout:
                return 'timeout'
            except OSError:
                return 'closed'
            if not reply:
                return 'closed'
            return 'ok' if reply in (b'S', b'N') else 'unexpected'
    except OSError:
        return 'unreachable'


def stalled(reference, sample):
    session, tx, rx = reference
    return (sample[0] == session and 0 <= sample[1] - tx < MIN_PROGRESS
            and 0 <= sample[2] - rx < MIN_PROGRESS)


def save(path, state):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(state))
    tmp.replace(path)


def check(path, now, active):
    state = json.loads(path.read_text()) if path.exists() else {'attempts': []}
    attempts = state['attempts'] = [t for t in state['attempts'] if now - t < 3600]
    previous = state.pop('streak', None)
    mode = 'repair' if active else 'observe'

    def finish(status):
        save(path, state)
        print(f'mode={mode} status={status}')

    try:
        before = snapshot()
        result = probe()
        if result != 'timeout':
            return finish(result)
        after = snapshot()
        if not stalled(before, after):
            return finish('changed-or-progress')
        if (previous and previous['active'] == active and 15 <= now - previous['last'] <= 30
                and stalled(previous['first'], before) and stalled(previous['first'], after)):
            count, first = previous['count'] + 1, previous['first']
        else:
            count, first = 1, before
        if count < FAILURES:
            state['streak'] = dict(count=count, first=first, last=now, active=active)
            return finish(f'timeout count={count}')
        if not active:
            return finish('would-recheck')
        if len(attempts) >= LIMIT:
            return finish('hourly-limit')
        if attempts and now - attempts[-1] < COOLDOWN:
            return finish('cooldown')

        # 先绑定进程实例，最终探测后重查进程启动时间、监听与传输 inode、累计进展。
        # PID 复用、缺少 pidfd、进程已退出均跳过，无 kill(pid) 或 SIGKILL 回退。
        fd = os.pidfd_open(int(first[0].split()[0]))
        try:
            if probe() != 'timeout' or not stalled(first, snapshot()):
                return finish('recheck-aborted')
            attempts.append(now)
            save(path, state)  # 在信号之前登记预算，发送中断也不会绕过限流
            signal.pidfd_send_signal(fd, signal.SIGTERM)
            print('mode=repair status=term-sent')
        finally:
            os.close(fd)
    except (Unsafe, OSError, ValueError, IndexError, subprocess.SubprocessError, AttributeError):
        finish('unsafe-or-unavailable')


def main():
    with (RUNTIME / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        check(RUNTIME / 'state.json', int(time.monotonic()), os.environ.get('REPAIR') == '1')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit('status=guard-error')
