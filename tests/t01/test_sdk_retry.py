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
        return attempts[0][3]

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

    def test_additional_tracking_and_registry_retry_classes(self):
        # The exact SDK retry policy is measured at a loopback origin. Each
        # request is checked for byte-for-byte stability across attempts.
        for operation, method, path, retry_count in [
            (lambda c: c.get_registered_model('fixture'), 'GET', 'registered-models/get', 2),
            (lambda c: c.log_metric('r1', 'metric', 1.0, timestamp=1000, step=0), 'POST', 'runs/log-metric', 2),
            (lambda c: c.delete_tag('r1', 'key'), 'POST', 'runs/delete-tag', 1),
        ]:
            for status, count in [(400, 1), (503, retry_count)]:
                with self.subTest(path=path, status=status):
                    self.check_attempts(operation, method, path, status, count)

    def test_additional_lost_ack_retry_classes(self):
        # The fixture treats duplicate writes as idempotent so this measures
        # client retry behavior, rather than deployed server behavior.
        for operation, path, retry_count in [
            (lambda c: c.log_metric('r1', 'metric', 1.0, timestamp=1000, step=0), 'runs/log-metric', 2),
            (lambda c: c.delete_tag('r1', 'key'), 'runs/delete-tag', 1),
        ]:
            with self.subTest(path=path):
                self.check_attempts(operation, 'POST', path, None, retry_count, lost_ack=True)

    def test_more_selected_route_errors_and_retries(self):
        for operation, method, path, retry_count in [
            (lambda c: c.get_metric_history('r1', 'metric'), 'GET', 'metrics/get-history', 2),
            # The SDK fetches the registered model before attempting the
            # tag operation, so an upstream failure stops at the read.
            (lambda c: c.set_registered_model_tag('fixture', 'key', 'value'), 'GET', 'registered-models/get', 2),
            (lambda c: c.delete_run('r1'), 'POST', 'runs/delete', 2),
        ]:
            for status, expected in [(400, 1), (503, retry_count)]:
                with self.subTest(path=path, status=status):
                    self.check_attempts(operation, method, path, status, expected)

    def test_named_create_reconciles_after_lost_response(self):
        attempts = []
        records = {}

        class Origin(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                attempts.append(('POST', urlsplit(self.path).path))
                self.assert_path = urlsplit(self.path).path
                if self.assert_path != '/api/2.0/mlflow/experiments/create':
                    self.send_error(404)
                    return
                records[body['name']] = '42'
                self.close_connection = True

            def do_GET(self):
                from urllib.parse import parse_qs
                parsed = urlsplit(self.path)
                attempts.append(('GET', parsed.path))
                name = parse_qs(parsed.query).get('experiment_name', [''])[0]
                if parsed.path != '/api/2.0/mlflow/experiments/get-by-name' or name not in records:
                    self.send_error(404)
                    return
                data = json.dumps({'experiment': {'experiment_id': records[name], 'name': name,
                    'artifact_location': 'synthetic', 'lifecycle_stage': 'active'}}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        with ThreadingHTTPServer(('127.0.0.1', 0), Origin) as server:
            worker = threading.Thread(target=server.serve_forever, args=(0.02,))
            worker.start()
            try:
                uri = 'http://127.0.0.1:' + str(server.server_port)
                with patch.dict(os.environ, {'MLFLOW_HTTP_REQUEST_MAX_RETRIES': '1',
                                             'MLFLOW_HTTP_REQUEST_TIMEOUT': '3',
                                             'MLFLOW_HTTP_REQUEST_BACKOFF_FACTOR': '0',
                                             'MLFLOW_ENABLE_TELEMETRY': 'false',
                                             'NO_PROXY': '127.0.0.1'}, clear=True):
                    client = MlflowClient(tracking_uri=uri, registry_uri=uri)
                    with self.assertRaises(MlflowException):
                        client.create_experiment('fixture')
                    experiment = client.get_experiment_by_name('fixture')
                    self.assertEqual(experiment.experiment_id, '42')
            finally:
                server.shutdown()
                worker.join()
        self.assertEqual(records, {'fixture': '42'})
        self.assertEqual(attempts, [('POST', '/api/2.0/mlflow/experiments/create'),
                                    ('GET', '/api/2.0/mlflow/experiments/get-by-name')])

    def test_run_creation_and_experiment_tag_after_lost_ack(self):
        # MLflow retries an identical tag mutation, but a lost create response
        # requires reconciliation before the caller can start another run.
        for operation, path, count in [
            (lambda c: c.create_run('1', start_time=1000, run_name='fixture'), 'runs/create', 1),
            (lambda c: c.set_experiment_tag('1', 'key', 'value'), 'experiments/set-experiment-tag', 2),
        ]:
            with self.subTest(path=path, status='lost'):
                self.check_attempts(operation, 'POST', path, None, count, lost_ack=True)
            for status, attempts in [(400, 1), (503, count)]:
                with self.subTest(path=path, status=status):
                    self.check_attempts(operation, 'POST', path, status, attempts)

    def test_search_retries_preserve_filters_and_paging(self):
        for search, path, expression in [
            (lambda client, **options: client.search_runs(['1'], **options),
             'runs/search', "tags.team = 'sample'"),
            (lambda client, **options: client.search_experiments(**options),
             'experiments/search', "name = 'sample'"),
        ]:
            def operation(client):
                return search(client, filter_string=expression, max_results=3, page_token='cursor')

            for status, attempts in [(400, 1), (503, 2)]:
                with self.subTest(path=path, status=status):
                    body = json.loads(self.check_attempts(operation, 'POST', path, status, attempts))
                    self.assertEqual(body['filter'], expression)
                    self.assertEqual(body['page_token'], 'cursor')
                    self.assertEqual(int(body['max_results']), 3)
