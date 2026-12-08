import json
import sqlite3
import tempfile
import unittest
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread

from watch import MeetingsAPI, scan


class WatchTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / '会议档案'
        self.root.mkdir()
        self.db_path = Path(self.temp.name) / 'state.sqlite3'
        self.requests = []
        self.queued = []
        self.lose_response = False
        test = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, data):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(data).encode())

            def do_GET(self):
                test.assertTrue(self.path.startswith('/api/v1/meeting-notes/runs?'))
                self.reply({'items': [{'id': run} for run in test.queued]})

            def do_POST(self):
                test.assertEqual(self.headers['X-API-Key'], 'local-test')
                test.assertEqual(self.path, '/api/v1/meeting-notes/sources/upload-task')
                payload = self.rfile.read(int(self.headers['Content-Length']))
                body = BytesParser(policy=default).parsebytes(
                    f'Content-Type: {self.headers["Content-Type"]}\r\n\r\n'.encode() + payload)
                fields = {p.get_param('name', header='content-disposition'): p for p in body.iter_parts()}
                test.assertEqual(fields['sourceId'].get_content(), 'archive-source')
                test.assertEqual(fields['mode'].get_content(), 'auto')
                test.requests.append((fields['file'].get_filename(), fields['file'].get_payload(decode=True)))
                runs = []
                if fields['autoParse'].get_content() == 'true':
                    test.queued.append('run1')
                    runs = [{'id': 'run1', 'assetId': 'meeting1'}]
                    if test.lose_response:
                        test.lose_response = False
                        self.close_connection = True
                        return
                self.reply({'import': {'assetIds': ['meeting1']}, 'runs': runs})

        server = HTTPServer(('127.0.0.1', 0), Handler)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.api = MeetingsAPI(server.server_port, 'local-test', 'archive-source')

    def cycle(self, init=False):
        db = sqlite3.connect(self.db_path)
        try:
            scan(db, self.root, self.api, Path('unused'), init)
        finally:
            db.close()

    def test_baseline_nested_file_partial_write_rename_and_restart(self):
        (self.root / '旧会议.md').write_text('已有内容')
        self.cycle(init=True)
        month = self.root / '2027-01'
        month.mkdir()
        (month / '原稿副本.md').write_text('已有内容')
        (month / '~$临时.docx').write_bytes(b'partial')
        new = month / '跟进会.md'
        new.write_text('前半段')
        self.cycle()
        new.write_text('最终纪要')
        self.cycle()
        self.assertEqual(self.requests, [])
        self.cycle()
        new.rename(month / '重命名.md')
        self.cycle()
        self.cycle()
        self.cycle(init=True)
        self.assertEqual(self.requests, [('跟进会.md', '最终纪要'.encode())])
        self.assertEqual(len(self.queued), 1)

    def test_lost_response_reconciles_existing_run_after_restart(self):
        self.cycle(init=True)
        (self.root / '新会议.txt').write_text('会议内容')
        self.cycle()
        self.lose_response = True
        self.cycle()
        with sqlite3.connect(self.db_path) as db:
            db.execute('UPDATE files SET retry_at=0')
        self.cycle()
        self.cycle()
        self.assertEqual(len(self.requests), 2)  # initial upload and import-only recovery
        self.assertEqual(len(self.queued), 1)
        with sqlite3.connect(self.db_path) as db:
            self.assertEqual(db.execute('SELECT meeting_id,run_id FROM receipts').fetchall(), [('meeting1', 'run1')])
