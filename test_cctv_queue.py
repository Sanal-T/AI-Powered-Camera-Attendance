import tempfile
import unittest
from unittest.mock import patch, Mock
from contextlib import closing
import requests
import cctv_queue as queue


class OfflineQueueTest(unittest.TestCase):
    def test_restart_and_retry(self):
        with tempfile.TemporaryDirectory() as folder:
            for _ in range(2):
                queue.enqueue(folder, 'http://localhost', {'deliveryId': 'a'*32})
            with patch.object(queue.requests, 'post', side_effect=requests.ConnectionError):
                queue.flush(folder)
            with closing(queue.connect(folder)) as db, db:
                self.assertEqual(db.execute('SELECT count(*) FROM events').fetchone()[0], 1)
                db.execute('UPDATE events SET due=0')
            response = Mock(ok=True)
            response.json.return_value = {'success': True, 'status': 'already_received'}
            with patch.object(queue.requests, 'post', return_value=response) as post:
                queue.flush(folder)
                queue.flush(folder)
                post.assert_called_once()
            with closing(queue.connect(folder)) as db:
                self.assertEqual(db.execute('SELECT count(*) FROM events').fetchone()[0], 0)
