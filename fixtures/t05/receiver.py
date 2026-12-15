"""Disposable loopback webhook receiver for Tenjin T05 qualification."""
import base64
import hashlib
import hmac
import socket
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def verify_signature(body, headers, secret):
    normalized = {key.lower(): value for key, value in headers.items()}
    delivery_id = normalized.get('x-mlflow-delivery-id')
    timestamp = normalized.get('x-mlflow-timestamp')
    signature = normalized.get('x-mlflow-signature')
    if not delivery_id or not timestamp or not signature:
        return False
    message = delivery_id.encode() + b'.' + timestamp.encode() + b'.' + body
    digest = base64.b64encode(hmac.new(secret.encode(), message, hashlib.sha256).digest()).decode()
    return hmac.compare_digest(signature, 'v1,' + digest)


class Receiver:
    def __init__(self, outcomes=None):
        self.outcomes = list(outcomes or ['success'])
        self.attempts = []
        self.effects = {}
        self.lock = threading.Lock()
        receiver = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get('Content-Length', '0'))
                body = self.rfile.read(length)
                delivery_id = self.headers.get('X-MLflow-Delivery-Id')
                with receiver.lock:
                    outcome = receiver.outcomes.pop(0) if receiver.outcomes else 'success'
                    receiver.attempts.append({'path': self.path, 'body': body,
                                              'headers': dict(self.headers), 'outcome': outcome})
                    if outcome in ('success', 'drop_ack', 'timeout') and delivery_id:
                        receiver.effects.setdefault(delivery_id, body)
                if outcome == 'timeout':
                    time.sleep(0.5)
                    return
                if outcome == 'drop_ack':
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.connection.close()
                    return
                self.send_response(503 if outcome == 'reject' else 200)
                self.end_headers()
                self.wfile.write(b'{}')

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def url(self):
        return f'http://127.0.0.1:{self.server.server_port}/webhook'

    def start(self):
        self.thread.start()
        return self

    def close(self):
        self.server.shutdown()
        self.thread.join(timeout=5)
        self.server.server_close()
        if self.thread.is_alive():
            raise RuntimeError('receiver did not stop')


@contextmanager
def receiver_pair(first=None, second=None):
    a = Receiver(first).start()
    try:
        b = Receiver(second).start()
        try:
            yield a, b
        finally:
            b.close()
    finally:
        a.close()
