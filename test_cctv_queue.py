import tempfile
import subprocess
import sys
import unittest
from unittest.mock import patch, Mock
from contextlib import closing
import requests
import cctv_queue as queue


class OfflineQueueTest(unittest.TestCase):
    def test_node_restart_with_concurrent_writers(self):
        # Isolated listener and spool. Never send test punches to the attendance server.
        script = """
        const server = require('http').createServer((req,res)=>{
          let body='';
          req.on('data', chunk=>body+=chunk);
          req.on('end', ()=>{
            console.log(JSON.parse(body).deliveryId);
            res.end(JSON.stringify({success:true}));
          });
        });
        server.listen(Number(process.argv[1]), '127.0.0.1', ()=>console.log(server.address().port));
        """
        def start(port):
            return subprocess.Popen(['node','-e',script,str(port)],stdout=subprocess.PIPE,text=True)
        with tempfile.TemporaryDirectory() as folder:
            with start(0) as server:
                port = int(server.stdout.readline())
                server.terminate()
            url = f'http://127.0.0.1:{port}/api/face/cctv-event'
            writer = """import sys,cctv_queue
for i in range(12):
    cctv_queue.enqueue(sys.argv[1],sys.argv[2],{'deliveryId':format(i,'032x')})
"""
            writers = [subprocess.Popen([sys.executable,'-c',writer,folder,url]) for _ in range(4)]
            self.assertEqual([p.wait(timeout=30) for p in writers],[0]*4)
            queue.flush(folder)
            with closing(queue.connect(folder)) as db, db:
                self.assertEqual(db.execute('SELECT count(*) FROM events').fetchone()[0],12)
                db.execute('UPDATE events SET due=0')
            with start(port) as server:
                try:
                    self.assertEqual(int(server.stdout.readline()),port)
                    queue.flush(folder)
                    queue.flush(folder)
                finally:
                    server.terminate()
                received = server.communicate(timeout=5)[0].splitlines()
            self.assertCountEqual(received,[format(i,'032x') for i in range(12)])
            with closing(queue.connect(folder)) as db:
                self.assertEqual(db.execute('SELECT count(*) FROM events').fetchone()[0],0)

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
