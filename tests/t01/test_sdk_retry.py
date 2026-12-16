"""Observe MLflow 3.18.0 retry decisions on a synthetic loopback origin."""
import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from urllib.parse import urlsplit

from mlflow import MlflowClient
from mlflow.exceptions import MlflowException


class RetryTests(unittest.TestCase):
    def check_attempts(self, operation, method, path, status, expected, *, lost_ack=False):
        attempts = []
        committed = set()

        class Origin(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def handle_request(self):
                body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
                attempts.append((self.command, urlsplit(self.path).path, self.path, body))
                if lost_ack and len(attempts) == 1:
                    # Apply the operation once, then drop its HTTP response.
                    committed.add((self.path, body))
                    self.close_connection = True
                    return
                if lost_ack:
                    # The synthetic store accepts an identical replay.
                    committed.add((self.path, body))
                    data = b'{}'
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/json')
                    self.send_header('Content-Length', str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                data = json.dumps({'error_code': 'TEMPORARILY_UNAVAILABLE' if status == 503
                                   else 'INVALID_PARAMETER_VALUE', 'message': 'fixture'}).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Retry-After', '0')
                self.end_headers()
                self.wfile.write(data)

            do_POST = do_GET = handle_request

        with ThreadingHTTPServer(('127.0.0.1', 0), Origin) as server:
            uri = 'http://127.0.0.1:' + str(server.server_port)
            worker = threading.Thread(target=server.serve_forever, args=(0.02,))
            worker.start()
            try:
                with patch.dict(os.environ, {'MLFLOW_HTTP_REQUEST_MAX_RETRIES': '1',
                                             'MLFLOW_HTTP_REQUEST_TIMEOUT': '3',
                                             'MLFLOW_HTTP_REQUEST_BACKOFF_FACTOR': '0',
                                             'MLFLOW_ENABLE_TELEMETRY': 'false',
                                             'MLFLOW_DISABLE_AGENT_HINT': '1',
                                             'NO_PROXY': '127.0.0.1'}, clear=True):
                    client = MlflowClient(tracking_uri=uri, registry_uri=uri)
                    if lost_ack and expected == 2:
                        operation(client)
                    else:
                        with self.assertRaises(MlflowException):
                            operation(client)
            finally:
                server.shutdown()
                worker.join()
        if lost_ack:
            self.assertEqual(len(committed), 1)
        self.assertEqual(len(attempts), expected, path)
        self.assertEqual(attempts[0][:2], (method, '/api/2.0/mlflow/' + path))
        self.assertEqual(attempts, [attempts[0]] * expected)

    def test_transient_retry_budget_and_permanent_errors(self):
        for op, method, path, transient in [
            (lambda c: c.get_run('r1'), 'GET', 'runs/get', 2),
            (lambda c: c.get_experiment('1'), 'GET', 'experiments/get', 2),
            (lambda c: c.log_param('r1', 'k', 'v'), 'POST', 'runs/log-parameter', 2),
            (lambda c: c.set_tag('r1', 'k', 'v'), 'POST', 'runs/set-tag', 2),
            (lambda c: c.create_experiment('fixture'), 'POST', 'experiments/create', 1),
            (lambda c: c.create_registered_model('fixture'), 'POST', 'registered-models/create', 1),
        ]:
            for status, count in [(400, 1), (503, transient)]:
                with self.subTest(path=path, status=status):
                    self.check_attempts(op, method, path, status, count)

    def test_lost_ack_after_synthetic_commit(self):
        # This witnesses SDK retry policy only. The origin models idempotence.
        for op, path, count in [
            (lambda c: c.log_param('r1', 'k', 'v'), 'runs/log-parameter', 2),
            (lambda c: c.set_tag('r1', 'k', 'v'), 'runs/set-tag', 2),
            (lambda c: c.create_experiment('fixture'), 'experiments/create', 1),
            (lambda c: c.create_registered_model('fixture'), 'registered-models/create', 1),
        ]:
            with self.subTest(path=path):
                self.check_attempts(op, 'POST', path, None, count, lost_ack=True)
