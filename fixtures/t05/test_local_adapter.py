import json
import os
import sqlite3
import unittest
from pathlib import Path

from local_adapter import LocalTransport, headers_for, send_loopback, synchronous_test, wire_body
from receiver import receiver_pair, verify_signature


EVENT = {'entity': 'registered_model', 'action': 'created',
         'timestamp': '2026-12-15T04:28:18.558186+00:00',
         'data': {'name': 'p01-model', 'tags': {}, 'description': ''}}


def policy(url, revision=1, key_ref=None):
    return {'url': url, 'revision': revision, 'enabled': True, 'approved': True, 'key_ref': key_ref}


class LocalAdapterTests(unittest.TestCase):
    def test_wire_matches_upstream_captures(self):
        capture = json.loads((Path(__file__).resolve().parents[2] / 'docs/fixtures/p01/webhooks.json').read_text())
        for row in capture['records']:
            raw = row['body_utf8'].encode()
            self.assertEqual(wire_body(json.loads(raw)), raw)
            expected = row['headers']
            actual = {k.lower(): v for k, v in headers_for(raw, expected['x-mlflow-delivery-id'],
                expected['x-mlflow-timestamp'], 'tenjin-p01-fixture-secret' if 'x-mlflow-signature' in expected else None).items()}
            self.assertEqual(actual, expected)

    def test_fanout_retry_late_dispatch_fencing_and_replay(self):
        with receiver_pair(['drop_ack', 'success'], ['success']) as (first, second):
            policies = {'signed': policy(first.url, key_ref='v1'), 'plain': policy(second.url)}
            transport = LocalTransport(policies, {'v1': 'fixture-secret'})
            one = transport.admit('event', 'signed', 1, EVENT, 1797308898)
            two = transport.admit('event', 'plain', 1, EVENT, 1797308898)
            self.assertEqual(transport.admit('event', 'signed', 1, EVENT, 1797308898), one)
            with self.assertRaises(ValueError):
                transport.admit('event', 'signed', 1, EVENT, 1797308899)
            self.assertNotEqual(one, two)
            self.assertIsNone(transport.attempt(one))
            self.assertEqual(transport.attempt(one), 200)
            self.assertEqual(transport.attempt(two), 200)
            transport.dispatch_mark(one)
            self.assertFalse(transport.dead_letter(one))
            self.assertFalse(transport.settle(one, 1, 503))
            self.assertEqual(transport.deliveries[one]['outcome'], 'success')
            policies['signed']['enabled'] = False
            self.assertIsNone(transport.attempt(one))
            self.assertEqual(transport.deliveries[one]['outcome'], 'success')
            self.assertEqual(len(first.attempts), 2)
            self.assertEqual(len(first.effects), 1)
            self.assertEqual(len(second.effects), 1)
            self.assertTrue(verify_signature(first.attempts[0]['body'], first.attempts[0]['headers'], 'fixture-secret'))
            self.assertNotIn('X-MLflow-Signature', second.attempts[0]['headers'])
            self.assertEqual(first.attempts[0]['headers']['X-MLflow-Delivery-Id'], first.attempts[1]['headers']['X-MLflow-Delivery-Id'])
            with self.assertRaises(PermissionError):
                transport.replay(one, 'cmd', False)
            # Positive replay is a separate opt-in experiment. Default and CI
            # qualification retain the denial check without activating it.
            if os.environ.get('TENJIN_LOCAL_POSITIVE_REPLAY') == '1':
                policies['signed'] = policy(second.url, revision=2)
                replay = transport.replay(one, 'cmd', True)
                self.assertEqual(replay, transport.replay(one, 'cmd', True))
                self.assertNotEqual(replay, one)
                self.assertEqual(transport.attempt(replay), 200)
                self.assertEqual(len(second.effects), 2)
                self.assertEqual(len(transport.audit), 1)
            else:
                self.assertEqual(transport.replays, {})
                self.assertEqual(transport.audit, [])

    def test_stale_attempt_cannot_settle(self):
        transport = LocalTransport({'s': policy('http://127.0.0.1:1/')}, {})
        one = transport.admit('event', 's', 1, EVENT, 123)
        old = transport.claim(one)
        current = transport.claim(one)
        self.assertFalse(transport.settle(one, old, 200))
        self.assertEqual(transport.deliveries[one]['outcome'], 'pending')
        self.assertTrue(transport.settle(one, current, 200))
        self.assertEqual(transport.deliveries[one]['outcome'], 'success')

    def test_committed_core_outbox_and_preserved_secret(self):
        root = Path(__file__).resolve().parents[2]
        manifest = json.loads((root / 'scripts/t02-d1/manifest.json').read_text())
        with sqlite3.connect(':memory:') as db, receiver_pair() as (first, second):
            db.execute('PRAGMA foreign_keys=ON')
            for name in manifest['fresh']:
                db.executescript((root / name).read_text())
            policies = {'signed': policy(first.url, key_ref='k'), 'plain': policy(second.url)}
            t = LocalTransport(policies, {'k': 'fixture-secret'})
            db.executemany('INSERT INTO webhook_subscriptions VALUES (?,?,?,1)',
                           [('signed', 1, 'registered_model.created'), ('plain', 1, 'registered_model.created')])
            db.execute("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('synthetic',1,'fixture')")
            with self.assertRaises(ValueError):
                t.admit_pending(db, 123, EVENT['timestamp'])
            db.rollback()
            self.assertEqual(t.admit_pending(db, 123, EVENT['timestamp']), [])
            db.executemany('INSERT INTO webhook_subscriptions VALUES (?,?,?,1)',
                           [('signed', 1, 'registered_model.created'), ('plain', 1, 'registered_model.created')])
            db.execute("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('synthetic',1,'fixture')")
            db.commit()
            ids = t.admit_pending(db, 123, EVENT['timestamp'])
            self.assertEqual(len(ids), 2)
            self.assertEqual(t.admit_pending(db, 123, EVENT['timestamp']), ids)
            self.assertEqual(t.admit_pending(db, 456, '2026-12-16T00:00:00+00:00'), ids)
            self.assertTrue(all(t.deliveries[i]['timestamp'] == 123 for i in ids))
            self.assertEqual(db.execute("SELECT count(*) FROM webhook_deliveries WHERE state='pending'").fetchone()[0], 2)
            for identifier in ids:
                self.assertEqual(t.attempt(identifier), 200)
            self.assertTrue(verify_signature(first.attempts[0]['body'], first.attempts[0]['headers'], 'fixture-secret'))
            with self.assertRaises(PermissionError):
                t.update_policy('signed', 2, authorized=False)
            t.update_policy('signed', 2, authorized=True)
            self.assertEqual(policies['signed']['key_ref'], 'k')
            t.update_policy('signed', 3, authorized=True, key_ref=None)
            self.assertIsNone(policies['signed']['key_ref'])

    def test_mixed_outbox_keeps_unsupported_separate_and_delivers_supported(self):
        root = Path(__file__).resolve().parents[2]
        manifest = json.loads((root / 'scripts/t02-d1/manifest.json').read_text())
        with sqlite3.connect(':memory:') as db, receiver_pair() as (first, _):
            for name in manifest['fresh']:
                db.executescript((root / name).read_text())
            db.executemany('INSERT INTO webhook_subscriptions VALUES (?,?,?,1)',
                           [('supported', 1, 'registered_model.created'), ('other', 1, 'model_version.created')])
            db.execute("INSERT INTO registry_events VALUES ('a-other','model_version.created','{}')")
            db.execute("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('model',1,'fixture')")
            db.commit()
            t = LocalTransport({'supported': policy(first.url)}, {})
            ids = t.admit_pending(db, 123, EVENT['timestamp'])
            self.assertEqual(len(ids), 1)
            self.assertEqual(t.unsupported[('a-other', 'other', 1, 0)], 'unsupported event type')
            self.assertEqual(t.attempt(ids[0]), 200)
            self.assertEqual(len(first.effects), 1)
            self.assertEqual(t.admit_pending(db, 999, '2026-12-17T00:00:00+00:00'), ids)
            self.assertEqual(len(t.unsupported), 1)
            self.assertEqual(db.execute("SELECT count(*) FROM webhook_deliveries WHERE state='pending'").fetchone()[0], 2)

    def test_missing_key_changed_revision_and_denied_sync(self):
        with receiver_pair() as (first, _):
            policies = {'signed': policy(first.url, key_ref='missing')}
            transport = LocalTransport(policies, {})
            one = transport.admit('event', 'signed', 1, EVENT, 123)
            self.assertIsNone(transport.attempt(one))
            self.assertEqual(transport.deliveries[one]['outcome'], 'pending')
            self.assertEqual(first.attempts, [])
            policies['signed']['revision'] = 2
            transport.attempt(one)
            self.assertEqual(transport.deliveries[one]['outcome'], 'suppressed')
            with self.assertRaises(PermissionError):
                synchronous_test(first.url, EVENT, 123, None, "wrong", "fixture-token")
            self.assertEqual(first.attempts, [])
            with self.assertRaises(ValueError):
                send_loopback('http://example.com/', b'{}', {})

    def test_sync_pinned_result_and_signature_modes(self):
        capture = json.loads((Path(__file__).resolve().parents[2] / 'docs/fixtures/p01/oracle.json').read_text())
        with receiver_pair(['success', 'reject'], ['success']) as (first, second):
            for name, receiver, key in [('signed', first, 'fixture-secret'), ('unsigned', second, None)]:
                result = synchronous_test(receiver.url, EVENT, 123, key, 'fixture-token', 'fixture-token')
                for field in ('success', 'response_status', 'error_message'):
                    self.assertEqual(result[field], capture[name + '_test'][field])
                self.assertEqual(result['response_body'], '{}')
                self.assertEqual(len(receiver.attempts), 1)
            self.assertTrue(verify_signature(first.attempts[0]['body'], first.attempts[0]['headers'], 'fixture-secret'))
            self.assertNotIn('X-MLflow-Signature', second.attempts[0]['headers'])
            failed = synchronous_test(first.url, EVENT, 123, None, 'fixture-token', 'fixture-token')
            self.assertEqual(failed, {'success': False, 'response_status': 503,
                                      'response_body': '{}', 'error_message': None})
            self.assertEqual(len(first.attempts), 2)

    def test_sync_timeout_never_resends(self):
        with receiver_pair(['timeout']) as (first, _):
            result = synchronous_test(first.url, EVENT, 123, None, 'fixture-token', 'fixture-token')
            self.assertFalse(result['success'])
            self.assertIsNone(result['response_status'])
            self.assertTrue(result['error_message'].startswith('Failed to test webhook:'))
            self.assertEqual(len(first.attempts), 1)
            self.assertEqual(len(first.effects), 1)


if __name__ == '__main__':
    unittest.main()
