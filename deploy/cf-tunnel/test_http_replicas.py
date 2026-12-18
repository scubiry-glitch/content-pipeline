import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import http_replicas as guard


def replica(port):
    return guard.Replica(Path(f'{port}.plist'), str(port), port, port, b'original')


class ReplicaTests(unittest.TestCase):
    def test_keeps_live_previous_and_staged_even_during_rollback(self):
        releases = list(map(replica, range(3087, 3093)))
        self.assertEqual(guard.candidates(releases, 3090, 3089), releases[:2])
        self.assertEqual(guard.candidates(releases, 3089, 3090), releases[:2])

    def test_blocks_ambiguous_or_incomplete_inventory(self):
        entries = [replica(3087), replica(3088), replica(3089)]
        for inventory, previous in [(entries, 3000), (entries, 3089), (entries * 2, 3088)]:
            with self.assertRaises(RuntimeError):
                guard.candidates(inventory, 3089, previous)

    def test_excludes_new_release_reusing_lower_port(self):
        releases = [replica(3087)._replace(created=3100), replica(3088), replica(3089)]
        self.assertEqual(guard.candidates(releases, 3089, 3088), [])

    def test_older_port_reconfigured_after_standby_but_before_new_promotion(self):
        prior = replica(3091)._replace(created=3092.5)
        entries = [prior, replica(3092), replica(3093)]
        self.assertEqual(guard.candidates(entries, 3093, 3092), [prior])

    def test_only_retire_verified_loopback_snapshots(self):
        tag = '1234-test'
        args = ['pnpm', 'exec', 'tsx', str(guard.RELEASES / tag / 'api/http-src/server.ts')]
        path = guard.AGENTS / (guard.PREFIX + tag + '.plist')
        env = dict(guard.FLAGS, PORT='3090')
        data = dict(Label=path.stem, ProgramArguments=args, EnvironmentVariables=env)
        self.assertEqual(guard.identify(path, data), (tag, 3090))
        for change in [dict(MN_WORKER_ONLY='true'), dict(DISPATCH_DISABLED='false'), dict(HOST='0.0.0.0')]:
            self.assertIsNone(guard.identify(path, dict(data, EnvironmentVariables=dict(env, **change))))
        self.assertIsNone(guard.identify(path, dict(data, ProgramArguments=['node', 'server.ts'])))
        self.assertIsNone(guard.identify(path, dict(data, Label='com.oz.pipeline-api')))

    def test_no_bootout_if_proxy_changed_or_socket_in_use(self):
        with tempfile.TemporaryDirectory() as temp:
            entry = replica(3087)._replace(path=Path(temp) / 'job.plist')
            entry.path.write_bytes(entry.raw)
            with patch.object(guard, 'live_pair', return_value=(3092, 3091)), \
                    patch.object(guard, 'idle_job', return_value='running'), \
                    patch.object(guard, 'ctl') as ctl:
                with self.assertRaises(RuntimeError):
                    guard.park(entry, (3091, 3090))
                ctl.assert_not_called()
                self.assertTrue(entry.path.exists())
            with patch.object(guard, 'idle_job', return_value=None), patch.object(guard, 'ctl') as ctl:
                guard.park(entry, (3091, 3090))
                ctl.assert_not_called()
                self.assertTrue(entry.path.exists())

    def test_guard_never_parks_live_or_standby_even_if_called_directly(self):
        with patch.object(guard, 'idle_job') as idle:
            for port in [3090, 3091, 3092]:
                guard.park(replica(port), (3091, 3090))
            idle.assert_not_called()

    def test_recheck_with_new_connections_cancels_bootout(self):
        with tempfile.TemporaryDirectory() as temp:
            entry = replica(3087)._replace(path=Path(temp) / 'job.plist')
            entry.path.write_bytes(entry.raw)
            with patch.object(guard, 'ARCHIVE', Path(temp) / 'parked'), patch.object(guard, 'ctl') as ctl, \
                    patch.object(guard, 'live_pair', return_value=(3091, 3090)), \
                    patch.object(guard, 'idle_job', side_effect=['running', None]):
                guard.park(entry, (3091, 3090))
                ctl.assert_not_called()
                self.assertTrue(entry.path.exists())

    def test_busy_or_unrecognised_listener_is_skipped(self):
        entry = replica(3087)
        lines = ['state = running', str(guard.RELEASES / entry.tag / 'api/http-src/server.ts')]
        lines.extend(f'{k} => {v}' for k, v in dict(guard.FLAGS, PORT='3087').items())
        job = Mock(stdout='\n'.join(lines), returncode=0)
        listen = 'n127.0.0.1:3087\nTST=LISTEN\n'
        sockets = Mock(stdout=listen, stderr='', returncode=0)
        with patch.object(guard, 'ctl', return_value=job), patch.object(guard.subprocess, 'run', return_value=sockets):
            self.assertEqual(guard.idle_job(entry), 'running')
            sockets.stdout += 'n127.0.0.1:3087->127.0.0.1:50000\nTST=ESTABLISHED\n'
            self.assertIsNone(guard.idle_job(entry))
            sockets.stdout = listen
            job.stdout += '\nMN_WORKER_ONLY => true'
            self.assertIsNone(guard.idle_job(entry))

    def test_unloaded_job_preserved_outside_login_folder(self):
        with tempfile.TemporaryDirectory() as temp:
            entry = replica(3087)._replace(path=Path(temp) / 'job.plist')
            entry.path.write_bytes(entry.raw)
            archive = Path(temp) / 'parked'
            with patch.object(guard, 'ARCHIVE', archive), patch.object(guard, 'idle_job', return_value='unloaded'), \
                    patch.object(guard, 'live_pair', return_value=(3091, 3090)), patch.object(guard, 'ctl') as ctl:
                guard.park(entry, (3091, 3090))
                ctl.assert_not_called()
                self.assertFalse(entry.path.exists())
                self.assertEqual((archive / 'job.plist').read_bytes(), entry.raw)


if __name__ == '__main__':
    unittest.main()
