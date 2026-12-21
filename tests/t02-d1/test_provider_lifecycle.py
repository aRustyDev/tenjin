import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('provider', Path(__file__).resolve().parents[2] / 'scripts/t02-d1/provider_lifecycle.py')
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
TARGET = {'account': 'fixture-account', 'kind': 'worker', 'name': 'fixture-worker', 'id': 'fixture-id'}

class Simulation(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.journal = p.Journal(Path(self.tmp.name) / 'receipt.json')
        self.http = p.SimulatedHTTP(page_size=1)
        self.op = p.Provider(self.http, 'operator-1', 'operator')
        self.verify = p.Provider(self.http, 'verifier-1', 'verifier')

    def test_create_journals_before_write_and_verifies(self):
        original = p.SimulatedHTTP.request
        def guarded(transport, method, path, body, identity):
            if method == 'PUT': self.assertEqual(self.journal.read()['state'], 'pending')
            return original(transport, method, path, body, identity)
        with patch.object(p.SimulatedHTTP, 'request', guarded):
            self.assertEqual(p.mutate(self.op, self.verify, self.journal, TARGET, 'create')['state'], 'confirmed')
        self.assertEqual(self.http.calls[-1], ('GET', '/resources/fixture-id', 'verifier-1'))
        self.assertEqual(self.journal.path.stat().st_mode & 0o777, 0o600)

    def test_lost_response_reconciles_without_mutation(self):
        self.http.fault = 'lost_mutation'
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
        before = len(self.http.calls)
        self.assertEqual(p.reconcile(self.verify, self.journal)['state'], 'confirmed')
        self.assertEqual(self.http.calls[before:], [('GET', '/inventory/1', 'verifier-1'), ('GET', '/resources/fixture-id', 'verifier-1')])
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, self.verify, self.journal, TARGET, 'create')

    def test_wrong_identity_d1_and_callable_transport_are_rejected(self):
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, p.Provider(self.http, 'operator-1', 'verifier'), self.journal, TARGET, 'create')
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, self.verify, self.journal, dict(TARGET, kind='d1'), 'create')
        with self.assertRaises(p.LifecycleError): p.Provider(lambda *x: None, 'x', 'operator')
        with self.assertRaises(p.LifecycleError): self.verify.request('DELETE', '/resources/x')
        self.assertEqual(self.http.calls, [])

    def test_mismatch_denied_without_mutation(self):
        self.http.resources[TARGET['id']] = dict(TARGET, account='other')
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, self.verify, self.journal, TARGET, 'delete')
        self.assertTrue(all(call[0] == 'GET' for call in self.http.calls))

    def test_verifier_denial_keeps_receipt_pending(self):
        self.http.fault = 'lost_mutation'
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
        self.http.fault = 'deny_read'
        with self.assertRaises(p.LifecycleError): p.reconcile(self.verify, self.journal)
        self.assertEqual(self.journal.read()['state'], 'pending')

    def test_lost_delete_reconciles_absence(self):
        self.http.resources[TARGET['id']] = dict(TARGET)
        self.http.fault = 'lost_mutation'
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, self.verify, self.journal, TARGET, 'delete')
        self.assertEqual(p.reconcile(self.verify, self.journal)['state'], 'confirmed')

    def test_duplicate_name_on_later_page_and_incomplete_inventory_fail_closed(self):
        self.http.resources['a'] = dict(TARGET, id='a', name='different')
        self.http.resources['z'] = dict(TARGET, id='z')
        with self.assertRaisesRegex(p.LifecycleError, 'name already exists'):
            p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
        self.assertIn(('GET', '/inventory/2', 'operator-1'), self.http.calls)
        self.assertFalse(self.journal.path.exists())
        self.http.fail_page = 2
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
        self.assertTrue(all(call[0] == 'GET' for call in self.http.calls))

    def test_exclusive_receipt_reservation_does_not_overwrite(self):
        self.journal.reserve({'state': 'pending'})
        with self.assertRaises(FileExistsError): self.journal.reserve({'state': 'replacement'})
        self.assertEqual(self.journal.path.read_text(), '{"state": "pending"}')

    def test_journal_failure_prevents_mutation(self):
        with patch.object(self.journal, 'reserve', side_effect=OSError('disk full')):
            with self.assertRaises(OSError): p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
        self.assertTrue(all(call[0] == 'GET' for call in self.http.calls))
        self.assertEqual(self.http.resources, {})

    def test_verifier_must_use_same_simulated_inventory(self):
        other = p.Provider(p.SimulatedHTTP(), 'verifier-1', 'verifier')
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, other, self.journal, TARGET, 'create')
        self.assertEqual(self.http.calls, [])

    def test_concurrent_same_name_creation_is_refused_and_unresolved(self):
        original = p.SimulatedHTTP.request
        competing = dict(TARGET, id='racing-id')
        def racing(transport, method, path, body, identity):
            if method == 'PUT': transport.resources[competing['id']] = competing
            return original(transport, method, path, body, identity)
        with patch.object(p.SimulatedHTTP, 'request', racing):
            with self.assertRaisesRegex(p.LifecycleError, 'ambiguous mutation'):
                p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
        self.assertNotIn(TARGET['id'], self.http.resources)
        self.assertEqual(self.journal.read()['state'], 'pending')
        with self.assertRaisesRegex(p.LifecycleError, 'unresolved'):
            p.reconcile(self.verify, self.journal)
        self.assertEqual(self.journal.read()['state'], 'pending')

    def test_interrupted_receipt_is_held_without_mutation_or_retry(self):
        def interrupted(value, stream, **kwargs):
            stream.write('{"version":')
            stream.flush()
            raise OSError('simulated interrupted write')
        with patch.object(p.json, 'dump', interrupted):
            with self.assertRaises(OSError): p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
        self.assertEqual(self.http.resources, {})
        before = list(self.http.calls)
        with self.assertRaisesRegex(p.LifecycleError, 'manual recovery'):
            p.reconcile(self.verify, self.journal)
        with self.assertRaisesRegex(p.LifecycleError, 'existing receipt'):
            p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
        self.assertEqual(self.http.calls, before)
        self.assertTrue(self.journal.path.exists())

    def test_wrong_verifier_cannot_reconcile(self):
        self.http.fault = 'lost_mutation'
        with self.assertRaises(p.LifecycleError): p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
        with self.assertRaises(p.LifecycleError): p.reconcile(p.Provider(self.http, 'other', 'verifier'), self.journal)
        self.assertEqual(self.journal.read()['state'], 'pending')
        with self.assertRaises(p.LifecycleError): p.reconcile(p.Provider(p.SimulatedHTTP(), 'verifier-1', 'verifier'), self.journal)

    def test_ambiguous_delete_with_incomplete_verifier_inventory_stays_pending(self):
        self.http.resources[TARGET['id']] = dict(TARGET)
        self.http.resources['a'] = dict(TARGET, id='a', name='other')
        self.http.resources['z'] = dict(TARGET, id='z', name='another')
        self.http.fault = 'lost_mutation'
        with self.assertRaisesRegex(p.LifecycleError, 'ambiguous mutation'):
            p.mutate(self.op, self.verify, self.journal, TARGET, 'delete')
        self.http.fail_page = 2
        before = len(self.http.calls)
        with self.assertRaises(p.LifecycleError):
            p.reconcile(self.verify, self.journal)
        self.assertEqual(self.journal.read()['state'], 'pending')
        self.assertTrue(all(call[0] == 'GET' for call in self.http.calls[before:]))
        self.http.fail_page = None
        self.assertEqual(p.reconcile(self.verify, self.journal)['state'], 'confirmed')

    def test_malformed_inventory_page_never_reserves_or_mutates(self):
        original = p.SimulatedHTTP.request
        for bad in ({'items': [], 'next': 1}, {'items': [], 'next': True},
                    {'items': 'invalid', 'next': None}, {'items': [], 'next': 3}):
            def malformed(transport, method, path, body, identity):
                if path == '/inventory/1':
                    return {'status': 200, 'result': bad}
                return original(transport, method, path, body, identity)
            with self.subTest(result=bad), patch.object(p.SimulatedHTTP, 'request', malformed):
                with self.assertRaises(p.LifecycleError):
                    p.mutate(self.op, self.verify, self.journal, TARGET, 'create')
                self.assertFalse(self.journal.path.exists())
                self.assertEqual(self.http.resources, {})

if __name__ == '__main__': unittest.main()
