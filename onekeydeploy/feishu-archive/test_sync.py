import hashlib
import sqlite3
import tempfile
import unittest
from pathlib import Path
from sync import inventory, open_catalog, sync_domain

class ArchiveSyncTest(unittest.TestCase):
    def test_verified_incremental_copy_survives_change_and_deletion(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp, 'source')
            source.mkdir()
            target = Path(tmp, 'mini')
            file = source / '含 空格.txt'
            file.write_bytes(b'one')
            def pull():
                return sync_domain(target, '98wiki', inventory(source), str(source) + '/')
            self.assertEqual(pull()['published'], 1)
            self.assertEqual(pull()['published'], 0)
            file.write_bytes(b'two')
            self.assertEqual(pull()['published'], 1)
            file.unlink()
            self.assertEqual(pull()['published'], 0)
            self.assertEqual((target/'98wiki/feishu'/file.name).read_bytes(), b'two')
            self.assertEqual((target/'.state/objects/98wiki'/hashlib.sha256(b'one').hexdigest()).read_bytes(), b'one')

    def test_changed_source_never_becomes_visible(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp,'source')
            source.mkdir()
            (source/'f').write_bytes(b'first')
            snapshot = inventory(source)
            (source/'f').write_bytes(b'second')
            dest = Path(tmp,'out')
            with self.assertRaises(ValueError):
                sync_domain(dest, '98wiki', snapshot, str(source)+'/')
            self.assertFalse((dest/'98wiki/feishu/f').exists())

    def test_document_channels_follow_vm46_filters_and_record_channel(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp, 'projects')
            (source/'repo/node_modules').mkdir(parents=True)
            (source/'repo/node_modules/a.md').write_bytes(b'skip')
            (source/'repo/README.md').write_bytes(b'skip')
            (source/'repo/logo.png').write_bytes(b'skip')
            (source/'repo/方案.docx').write_bytes(b'keep')
            (source/'repo/.rsync-tmp').mkdir()
            (source/'repo/.rsync-tmp/半成品.pdf').write_bytes(b'partial')
            rows = inventory(source, documents_only=True)
            self.assertEqual([r[0] for r in rows], ['repo/方案.docx'])
            target = Path(tmp, 'mini')
            self.assertEqual(sync_domain(target, '99wiki', rows, str(source) + '/', 'projects')['published'], 1)
            self.assertEqual((target/'99wiki/projects/repo/方案.docx').read_bytes(), b'keep')
            with sqlite3.connect(target/'.state/catalog.sqlite3') as db:
                self.assertEqual(db.execute('SELECT channel,path FROM originals').fetchall(), [('projects', 'repo/方案.docx')])
            with self.assertRaises(ValueError):
                sync_domain(target, '98wiki', rows, str(source) + '/', 'wechat')

    def test_public_affairs_is_separate_and_incremental(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp, 'source')
            source.mkdir()
            (source/'会议.md').write_text('synthetic archive fixture')
            target = Path(tmp, 'mini')
            rows = inventory(source)
            self.assertEqual(sync_domain(target, 'public-affairs', rows, str(source)+'/', 'feishu')['published'], 1)
            self.assertEqual(sync_domain(target, 'public-affairs', rows, str(source)+'/', 'feishu')['published'], 0)
            self.assertFalse((target/'98wiki/feishu/会议.md').exists())
            with sqlite3.connect(target/'.state/catalog.sqlite3') as db:
                self.assertEqual(db.execute('SELECT DISTINCT domain FROM originals').fetchall(), [('public-affairs',)])

    def test_old_catalog_without_channel_is_migrated_as_feishu(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            with sqlite3.connect(state/'catalog.sqlite3') as db:
                db.execute('CREATE TABLE originals(domain TEXT, path TEXT, sha TEXT, size INTEGER, PRIMARY KEY(domain,path,sha))')
                db.execute("INSERT INTO originals VALUES('98wiki','a.pdf','x',1)")
            db = open_catalog(state)
            try:
                self.assertEqual(db.execute('SELECT domain,path,sha,size,channel FROM originals').fetchall(), [('98wiki','a.pdf','x',1,'feishu')])
                db.execute("INSERT INTO originals(domain,path,sha,size,channel) VALUES('98wiki','a.pdf','x',1,'projects')")
                self.assertEqual(db.execute('SELECT count(*) FROM originals').fetchone()[0], 2)
            finally:
                db.close()
