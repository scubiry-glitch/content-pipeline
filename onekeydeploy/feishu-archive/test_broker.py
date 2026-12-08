import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from broker import connect, enqueue, claim, finish

class WorkerQueueTest(unittest.TestCase):
    def test_expired_lease_and_lost_ack(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = connect(Path(tmp)/'jobs.sqlite3')
            sha = hashlib.sha256(b'hello').hexdigest()
            enqueue(db, '98wiki', sha, 'txt', 5)
            a = claim(db, 100)
            self.assertIsNone(claim(db, 101))
            b = claim(db, 10000)
            self.assertNotEqual(a['lease'], b['lease'])
            result = {'sha':sha,'version':b['version'],'worker':'test','text':'hello',
                      'points':[{'unit':'paragraph','index':1,'text':'hello'}],'signalTier':'low'}
            self.assertEqual(finish(db,a['lease'],result),'stale')
            self.assertEqual(finish(db,b['lease'],result),'accepted')
            self.assertEqual(finish(db,b['lease'],result),'accepted')
            self.assertIsNone(claim(db, 20000))
            self.assertEqual(db.execute("SELECT count(*) FROM jobs WHERE state='done'").fetchone()[0],1)
            db.close()
