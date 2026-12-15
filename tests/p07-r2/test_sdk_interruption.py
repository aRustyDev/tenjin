import http.server
import threading
import unittest

import requests
from sdk_interruption import InterruptedPart


class Handler(http.server.BaseHTTPRequestHandler):
    def do_PUT(self):
        declared = int(self.headers['Content-Length'])
        body = self.rfile.read(declared)
        if self.path.endswith('partNumber=1'):
            self.send_response(200)
            self.end_headers()
        else:
            self.server.observed = (declared, len(body))
            self.server.done.set()

    def log_message(self, *args):
        pass


class FaultControl(unittest.TestCase):
    def test_peer_receives_partial_body_before_disconnect(self):
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        server.done = threading.Event()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f'http://127.0.0.1:{server.server_port}/?partNumber='
            fault = InterruptedPart(requests.put)
            self.assertEqual(fault.put(url + '1', data=b'first').status_code, 200)
            with self.assertRaises(requests.ConnectionError):
                fault.put(url + '2', data=b'a' * (8 * 1024 * 1024))
            self.assertTrue(server.done.wait(5))
            self.assertEqual(server.observed, (8 * 1024 * 1024, 1024 * 1024))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)


if __name__ == '__main__':
    unittest.main()
