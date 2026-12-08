import hashlib
import tempfile
import unittest
from pathlib import Path
from sync import inventory, sync_domain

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
