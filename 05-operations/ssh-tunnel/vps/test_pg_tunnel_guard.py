"""Offline fixtures only. Run python3 -B -m unittest discover -s 05-operations/ssh-tunnel/vps."""
import contextlib
import io
import os
from pathlib import Path
import plistlib
import signal
import socket
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import pg_tunnel_guard as guard

MAC = Path(__file__).resolve().parents[1] / 'mac'
LISTENER = 'tcp LISTEN 0 128 127.0.0.1:15432 0.0.0.0:* users:(("sshd",pid=123,fd=6)) ino:1234 sk:abc'
SSH = ('ESTAB 0 0 192.0.2.1:22 192.0.2.2:52222 users:(("sshd",pid=123,fd=5)) ino:5678 sk:def'
       ' cubic bytes_acked:1024 bytes_received:2048')
SESSION = '123 999 1234 5678'


class Ownership(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        leaf = root / '123'
        (leaf / 'task/123').mkdir(parents=True)
        (leaf / 'task/123/children').write_text('')
        (leaf / 'exe').symlink_to('/usr/sbin/sshd')
        (leaf / 'cmdline').write_bytes(b'sshd: root@notty\0\0')
        (leaf / 'stat').write_text('123 (sshd) S 12 ' + '0 ' * 17 + '999 0')
        (root / 'sshd.pid').write_text('12\n')
        self.leaf = leaf
        for name, path in [('PROC', root), ('MASTER', root / 'sshd.pid')]:
            p = patch.object(guard, name, path)
            p.start()
            self.addCleanup(p.stop)

    def snapshot(self, listeners=LISTENER, transport=SSH):
        with patch.object(guard, 'ss', side_effect=[listeners, LISTENER[4:] + '\n' + transport]):
            return guard.snapshot()

    def test_different_session_on_neighbor_port_is_ignored(self):
        other = LISTENER.replace('15432', '15433').replace('pid=123', 'pid=124')
        self.assertEqual(self.snapshot(LISTENER + '\n' + other), (SESSION, 1024, 2048))

    def test_refuse_shared_non_loopback_or_ambiguous_listener(self):
        for row in ['', LISTENER.replace('127.0.0.1', '0.0.0.0'), LISTENER.replace('sshd', 'node'),
                    LISTENER.replace('))', '),("sshd",pid=124,fd=7))'),
                    LISTENER + '\n' + LISTENER.replace('15432', '15433'),
                    LISTENER + '\n' + LISTENER.replace('tcp LISTEN', 'udp UNCONN').replace('15432', '53'),
                    LISTENER + '\n' + LISTENER.replace('pid=123', 'pid=124')]:
            with self.subTest(row=row), self.assertRaises(guard.Unsafe):
                self.snapshot(row)

    def test_refuse_unmeasurable_or_ambiguous_ssh_flow(self):
        for row in ['', SSH + '\n' + SSH, SSH.replace('bytes_received:', 'bla:'),
                    SSH.replace('pid=123', 'pid=1234')]:
            with self.subTest(row=row), self.assertRaises(guard.Unsafe):
                self.snapshot(transport=row)

    def test_refuse_extra_connection_or_changed_listener(self):
        (self.leaf / 'cmdline').write_bytes(b'sshd: root    \0')
        forwarded = 'ESTAB 0 0 127.0.0.1:15432 127.0.0.1:45500 users:(("sshd",pid=123,fd=7))'
        self.assertEqual(self.snapshot(transport=SSH + '\n' + forwarded), (SESSION, 1024, 2048))
        with self.assertRaises(guard.Unsafe):
            self.snapshot(transport=SSH + '\n' + forwarded.replace(':15432', ':15433'))
        with patch.object(guard, 'ss', side_effect=[LISTENER, SSH]), self.assertRaises(guard.Unsafe):
            guard.snapshot()

    def test_refuse_extra_threads_and_allow_ss_padding(self):
        self.assertEqual(self.snapshot('  ' + LISTENER), (SESSION, 1024, 2048))
        (self.leaf / 'task/122').mkdir()
        with self.assertRaises(guard.Unsafe):
            self.snapshot()

    def test_refuse_master_non_child_non_leaf_or_not_dedicated(self):
        for name, data in [('../sshd.pid', '123'), ('../sshd.pid', '13'),
                           ('task/123/children', '125 '), ('cmdline', 'sshd: root@pts/0')]:
            path = self.leaf / name
            original = path.read_bytes()
            path.write_text(data)
            with self.subTest(name=name), self.assertRaises(guard.Unsafe):
                self.snapshot()
            path.write_bytes(original)
        (self.leaf / 'exe').unlink()
        (self.leaf / 'exe').symlink_to('/tmp/sshd')
        with self.assertRaises(guard.Unsafe):
            self.snapshot()


class Probe(unittest.TestCase):
    @patch('socket.create_connection')
    def test_only_no_response_after_sending_ssl_request_counts(self, connect):
        conn = connect.return_value.__enter__.return_value
        for reply, status in [(b'S', 'ok'), (b'N', 'ok'), (b'', 'closed'), (b'?', 'unexpected'),
                              (ConnectionResetError(), 'closed'), (socket.timeout(), 'timeout')]:
            conn.recv.side_effect = [reply]
            self.assertEqual(guard.probe(), status)
        conn.sendall.assert_called_with(bytes.fromhex('0000000804d2162f'))
        self.assertEqual(connect.call_args.args[0], ('127.0.0.1', 15432))
        conn.sendall.side_effect = socket.timeout()
        self.assertNotEqual(guard.probe(), 'timeout')
        connect.side_effect = socket.timeout()
        self.assertNotEqual(guard.probe(), 'timeout')


class Recovery(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / 'state.json'
        self.log = io.StringIO()
        self.clock = 10000
        self.view = (SESSION, 1024, 2048)
        for module, name, value in [(guard, 'snapshot', self.view), (guard, 'probe', 'timeout'),
                                    (os, 'pidfd_open', 77), (os, 'close', None),
                                    (signal, 'pidfd_send_signal', None)]:
            p = patch.object(module, name, return_value=value, create=True)
            setattr(self, name, p.start())
            self.addCleanup(p.stop)

    def ticks(self, count, active=True):
        for _ in range(count):
            with contextlib.redirect_stdout(self.log):
                guard.check(self.path, self.clock, active)
            self.clock += 20

    def test_four_failures_then_final_reprobe_then_only_pidfd_term(self):
        self.ticks(3)
        self.pidfd_open.assert_not_called()
        self.ticks(1)
        self.assertEqual(self.probe.call_count, 5)
        self.pidfd_open.assert_called_once_with(123)
        self.pidfd_send_signal.assert_called_once_with(77, signal.SIGTERM)
        self.close.assert_called_once_with(77)

    def test_observation_does_not_arm_recovery(self):
        self.ticks(5, active=False)
        self.ticks(1)
        self.pidfd_send_signal.assert_not_called()
        self.assertIn('observe', self.log.getvalue())

    def test_any_other_probe_result_breaks_streak(self):
        for result in ('ok', 'closed', 'unexpected', 'unreachable'):
            self.ticks(3)
            self.probe.return_value = result
            self.ticks(1)
            self.probe.return_value = 'timeout'
        self.pidfd_send_signal.assert_not_called()

    def test_large_gap_or_rapid_manual_checks_do_not_count(self):
        self.ticks(3)
        self.clock += 90
        self.ticks(1)
        for _ in range(4):
            self.clock -= 19
            self.ticks(1)
        self.pidfd_send_signal.assert_not_called()

    def test_different_process_start_or_flow_progress_breaks_streak(self):
        for change in [(SESSION.replace('999', '1000'), 1024, 2048),
                       (SESSION, 8000, 2048), (SESSION, 1024, 9000),
                       (SESSION, 1000, 2000)]:
            self.snapshot.return_value = self.view
            self.ticks(3)
            self.snapshot.return_value = change
            self.ticks(1)
            self.pidfd_send_signal.assert_not_called()

    def test_final_probe_recovers(self):
        self.ticks(3)
        self.probe.side_effect = ['timeout', 'ok']
        self.ticks(1)
        self.pidfd_send_signal.assert_not_called()

    def test_changed_snapshot_after_final_probe_blocks_signal(self):
        for change in [('123 1000 1234 5678', 1024, 2048), (SESSION, 1024, 9999),
                       guard.Unsafe('secret')]:
            self.snapshot.side_effect = None
            self.ticks(3)
            self.snapshot.side_effect = [self.view, self.view, change]
            self.ticks(1)
            self.pidfd_send_signal.assert_not_called()
            self.assertNotIn('secret', self.log.getvalue())

    def test_unsafe_before_probe_breaks_streak_without_logging_details(self):
        self.ticks(3)
        self.snapshot.side_effect = guard.Unsafe('secret')
        self.ticks(1)
        self.snapshot.side_effect = None
        self.ticks(1)
        self.pidfd_send_signal.assert_not_called()
        self.assertNotIn('secret', self.log.getvalue())

    def test_pidfd_missing_fails_closed(self):
        self.pidfd_open.side_effect = ProcessLookupError('secret')
        self.ticks(4)
        self.assertNotIn('secret', self.log.getvalue())
        self.pidfd_send_signal.assert_not_called()

    def test_cooldown_and_hourly_limit(self):
        self.ticks(9)
        self.assertEqual(self.pidfd_send_signal.call_count, 1)
        for _ in range(3):
            self.clock += 310
            self.ticks(4)
        self.assertEqual(self.pidfd_send_signal.call_count, 3)
        self.clock += 3601
        self.ticks(4)
        self.assertEqual(self.pidfd_send_signal.call_count, 4)


class Unit(unittest.TestCase):
    def test_default_is_observe_explicit_opt_in_only(self):
        with TemporaryDirectory() as tmp, patch.object(guard, 'RUNTIME', Path(tmp)), patch.object(guard, 'check') as check:
            for env, active in [({}, False), ({'REPAIR': 'true'}, False), ({'REPAIR': '1'}, True)]:
                with patch.dict(os.environ, env, clear=True):
                    guard.main()
                self.assertIs(check.call_args.args[-1], active)
        service = Path(__file__).with_name('pg-tunnel-15432.service').read_text()
        self.assertIn('RuntimeDirectoryPreserve=yes', service)
        self.assertNotIn('REPAIR=1', service)
        timer = Path(__file__).with_name('pg-tunnel-15432.timer').read_text()
        self.assertIn('OnUnitActiveSec=20s', timer)


class Mini(unittest.TestCase):
    def plist(self, suffix):
        return plistlib.loads((MAC / ('com.contentpipeline.db-tunnel-14' + suffix + '.plist')).read_bytes())

    def test_dedicated_client(self):
        config = self.plist('')
        args = config['ProgramArguments']
        self.assertEqual(args[args.index('-R') + 1], '127.0.0.1:15432:127.0.0.1:5432')
        self.assertEqual(config['SoftResourceLimits']['NumberOfFiles'], 8192)
        self.assertIn('ServerAliveInterval=15', args)
        self.assertIn('ServerAliveCountMax=4', args)
        self.assertIn('ControlPath=none', args)
        self.assertIn('ExitOnForwardFailure=yes', args)

    def test_observer_does_not_restart_or_log_ssh_output(self):
        config = self.plist('-watchdog')
        script = MAC / Path(config['ProgramArguments'][0]).name
        self.assertEqual(script.name, 'observe-tunnel-14.sh')
        with TemporaryDirectory() as directory:
            stub = Path(directory) / 'ssh'
            stub.write_text('#!/bin/bash\necho secret >&2\necho secret\nexit 10\n')
            stub.chmod(0o700)
            env = dict(config['EnvironmentVariables'], SSH_BIN=str(stub))
            for _ in range(5):
                result = subprocess.run(['bash', script], env=env, capture_output=True, text=True, check=True)
                self.assertIn('rc=10', result.stdout)
                self.assertNotIn('secret', result.stdout + result.stderr)
        self.assertNotIn('launchctl', script.read_text())
