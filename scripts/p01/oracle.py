#!/usr/bin/env python3
"""Capture synthetic MLflow 3.18.0 behavior using a disposable local server."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import mlflow
import requests
from cryptography.fernet import Fernet
from mlflow import MlflowClient
from mlflow.entities.webhook import WebhookAction, WebhookEntity, WebhookEvent
from mlflow.store.artifact.http_artifact_repo import HttpArtifactRepository

SECRET = "tenjin-p01-fixture-secret"
ROOT = Path(__file__).resolve().parents[2]


class Receiver(BaseHTTPRequestHandler):
    records = []
    artifact_requests = []

    def do_GET(self):
        self.artifact_requests.append({'method': 'GET', 'path': self.path})
        self.send_response(404)
        self.end_headers()

    def do_PUT(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        self.artifact_requests.append({'method': 'PUT', 'path': self.path, 'body_utf8': body.decode()})
        self.send_response(200)
        self.end_headers()

    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        headers = {k.lower(): v for k, v in self.headers.items() if k.lower().startswith('x-mlflow-') or k.lower() == 'content-type'}
        self.records.append({'case': self.path.lstrip('/'), 'body_utf8': body.decode(), 'headers': headers})
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'ok')

    def log_message(self, *args):
        pass


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def main():
    assert mlflow.__version__ == '3.18.0', mlflow.__version__
    receiver = ThreadingHTTPServer(('127.0.0.1', 0), Receiver)
    thread = threading.Thread(target=receiver.serve_forever, daemon=True)
    thread.start()
    port = free_port()
    base = f'http://127.0.0.1:{port}'
    receipts = {}
    process = None
    try:
        with tempfile.TemporaryDirectory(prefix='tenjin-p01-') as scratch:
            env = os.environ.copy()
            env.update({'MLFLOW_WEBHOOK_ALLOWED_SCHEMES': 'http', 'MLFLOW_WEBHOOK_ALLOW_PRIVATE_IPS': 'true', 'MLFLOW_WEBHOOK_SECRET_ENCRYPTION_KEY': Fernet.generate_key().decode(), 'MLFLOW_WEBHOOK_CACHE_TTL': '0', 'MLFLOW_WEBHOOK_REQUEST_MAX_RETRIES': '0', 'MLFLOW_SERVER_ENABLE_JOB_EXECUTION': 'false'})
            with open(Path(scratch) / 'server.log', 'w+') as log:
                process = subprocess.Popen([sys.executable, '-m', 'mlflow', 'server', '--host', '127.0.0.1', '--port', str(port), '--workers', '1', '--backend-store-uri', f'sqlite:///{scratch}/state.db', '--default-artifact-root', Path(scratch, 'artifacts').as_uri()], env=env, stdout=log, stderr=subprocess.STDOUT)
                for _ in range(120):
                    if process.poll() is not None:
                        log.seek(0)
                        raise RuntimeError('server exited: ' + log.read()[-4000:])
                    try:
                        if requests.get(base + '/health', timeout=1).ok:
                            break
                    except requests.RequestException:
                        pass
                    time.sleep(.5)
                else:
                    raise TimeoutError('server did not become ready')

                def call(name, method, path, **kwargs):
                    response = requests.request(method, base + path, timeout=10, **kwargs)
                    receipts[name] = {'status': response.status_code, 'body': response.json()}
                    return response

                call('server_info', 'GET', '/api/3.0/mlflow/server-info').raise_for_status()
                client = MlflowClient(tracking_uri=base, registry_uri=base)
                experiment = client.create_experiment('p01-experiment')
                run = client.create_run(experiment)
                client.log_param(run.info.run_id, 'color', 'blue')
                client.log_metric(run.info.run_id, 'score', 0.5, timestamp=1000, step=1)
                client.set_tag(run.info.run_id, 'fixture', 'p01')
                result = client.get_run(run.info.run_id)
                assert result.data.params['color'] == 'blue' and result.data.metrics['score'] == .5 and result.data.tags['fixture'] == 'p01'
                receipts['sdk_readback'] = {'experiment_id': experiment, 'run_id': run.info.run_id, 'params': result.data.params, 'metrics': result.data.metrics, 'tags': result.data.tags}
                missing = call('missing_run', 'GET', '/api/2.0/mlflow/runs/get', params={'run_id': '0' * 32})
                duplicate = call('duplicate_experiment', 'POST', '/api/2.0/mlflow/experiments/create', json={'name': 'p01-experiment'})
                conflict = call('immutable_parameter', 'POST', '/api/2.0/mlflow/runs/log-parameter', json={'run_id': run.info.run_id, 'key': 'color', 'value': 'red'})
                assert all(r.status_code >= 400 for r in (missing, duplicate, conflict))
                event = WebhookEvent(WebhookEntity.REGISTERED_MODEL, WebhookAction.CREATED)
                hook_ids = []
                for name, secret in [('signed', SECRET), ('unsigned', None)]:
                    hook = client.create_webhook(name=name, url=f'http://127.0.0.1:{receiver.server_port}/{name}', events=[event], secret=secret)
                    hook_ids.append(hook.webhook_id)
                    result = client.test_webhook(hook.webhook_id)
                    assert result.success and result.response_status == 200
                    receipts[name + '_test'] = {'success': result.success, 'response_status': result.response_status, 'error_message': result.error_message}
                client.create_registered_model('p01-model')
                version = client.create_model_version('p01-model', source=run.info.artifact_uri + '/model', run_id=run.info.run_id)
                client.set_registered_model_alias('p01-model', 'champion', version.version)
                assert client.get_model_version_by_alias('p01-model', 'champion').version == version.version
                receipts['registry_readback'] = {'model': 'p01-model', 'version': version.version, 'alias': 'champion'}
                for _ in range(100):
                    if len(Receiver.records) >= 4:
                        break
                    time.sleep(.1)
                assert len(Receiver.records) == 4, Receiver.records
                for record in Receiver.records:
                    headers = record['headers']
                    if record['case'] == 'signed':
                        content = f"{headers['x-mlflow-delivery-id']}.{headers['x-mlflow-timestamp']}.{record['body_utf8']}".encode()
                        signature = 'v1,' + base64.b64encode(hmac.new(SECRET.encode(), content, hashlib.sha256).digest()).decode()
                        assert hmac.compare_digest(signature, headers['x-mlflow-signature'])
                    else:
                        assert 'x-mlflow-signature' not in headers
                for hook_id in hook_ids:
                    client.delete_webhook(hook_id)
                artifact_file = Path(scratch) / 'discovery-failure.txt'
                artifact_file.write_text('synthetic artifact')
                artifact_repo = HttpArtifactRepository(f'http://127.0.0.1:{receiver.server_port}/api/2.0/mlflow-artifacts/artifacts/root')
                artifact_repo.log_artifact(str(artifact_file))
                assert any(item['method'] == 'GET' and 'server-info' in item['path'] for item in Receiver.artifact_requests)
                assert any(item['method'] == 'PUT' and item.get('body_utf8') == 'synthetic artifact' for item in Receiver.artifact_requests)
                receipts['failed_discovery'] = {'requests': Receiver.artifact_requests, 'observation': 'Stock SDK falls back to proxy PUT after discovery returns 404.'}
                output = ROOT / 'docs/fixtures/p01'
                (output / 'webhooks.json').write_text(json.dumps({'records': Receiver.records}, indent=2) + '\n')
                (output / 'oracle.json').write_text(json.dumps(receipts, indent=2) + '\n')
                print('PASS server discovery, SDK run/readback, errors, registry, signed and unsigned send/test')
                process.terminate()
                process.wait(timeout=15)
    finally:
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        receiver.shutdown()
        receiver.server_close()
        thread.join(timeout=5)


if __name__ == '__main__':
    main()
