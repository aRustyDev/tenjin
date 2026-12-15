import base64
import hashlib
import hmac
import http.client
import unittest
import urllib.parse

from receiver import receiver_pair, verify_signature


class ReceiverTests(unittest.TestCase):
    def post(self, receiver, delivery_id, body, headers=None):
        parsed = urllib.parse.urlsplit(receiver.url)
        connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=2)
        try:
            connection.request('POST', parsed.path, body, {'X-MLflow-Delivery-Id': delivery_id, **(headers or {})})
            response = connection.getresponse()
            response.read()
            return response.status
        finally:
            connection.close()

    def test_two_receivers_keep_attempts_and_effects_separate(self):
        with receiver_pair(['reject', 'drop_ack', 'success'], ['success']) as (a, b):
            self.assertNotEqual(a.url, b.url)
            self.assertEqual(self.post(a, 'delivery-a', b'payload'), 503)
            with self.assertRaises(http.client.RemoteDisconnected):
                self.post(a, 'delivery-a', b'payload')
            self.assertEqual(self.post(a, 'delivery-a', b'payload'), 200)
            self.assertEqual(self.post(b, 'delivery-b', b'payload'), 200)
            self.assertEqual(len(a.attempts), 3)
            self.assertEqual(a.effects, {'delivery-a': b'payload'})
            self.assertEqual(b.effects, {'delivery-b': b'payload'})
            self.assertEqual(len(b.attempts), 1)

    def test_timeout_records_effect_without_a_second_attempt(self):
        with receiver_pair(['timeout']) as (receiver, _):
            parsed = urllib.parse.urlsplit(receiver.url)
            connection = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=0.1)
            try:
                connection.request('POST', parsed.path, b'payload', {'X-MLflow-Delivery-Id': 'timeout-id'})
                with self.assertRaises(TimeoutError):
                    connection.getresponse()
            finally:
                connection.close()
            self.assertEqual(len(receiver.attempts), 1)
            self.assertEqual(receiver.effects, {'timeout-id': b'payload'})

    def test_signature_uses_exact_body_and_requires_headers(self):
        secret = 'synthetic-local-key'
        body = b'{"entity": "registered_model", "action": "created"}'
        message = b'delivery-1.1700000000.' + body
        signature = 'v1,' + base64.b64encode(hmac.new(secret.encode(), message, hashlib.sha256).digest()).decode()
        headers = {'X-MLflow-Delivery-Id': 'delivery-1', 'X-MLflow-Timestamp': '1700000000', 'X-MLflow-Signature': signature}
        self.assertTrue(verify_signature(body, headers, secret))
        self.assertFalse(verify_signature(body + b' ', headers, secret))
        self.assertFalse(verify_signature(body, {}, secret))


if __name__ == '__main__':
    unittest.main(verbosity=2)
