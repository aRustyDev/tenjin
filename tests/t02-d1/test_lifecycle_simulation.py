import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('lifecycle', Path(__file__).resolve().parents[2] / 'scripts/t02-d1/lifecycle_simulation.py')
lifecycle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lifecycle)

TARGET = {'account_id': 'a' * 32, 'database_name': 'tenjin-t02-qual-fixture',
          'database_id': '11111111-1111-1111-1111-111111111111',
          'webhooks_enabled': False, 'r2_enabled': False}


class Provider:
    def __init__(self, store):
        self.store = store
        self.deletes = 0
        self.fail_create = False
        self.fail_read = False
        self.fail_delete = False

    def find_by_name(self, account, name):
        return [x for x in self.store.values() if x['account_id'] == account and x['database_name'] == name]

    def create(self, account, name):
        if (account, TARGET['database_id']) in self.store or self.find_by_name(account, name):
            raise ValueError('resource collision')
        self.store[(account, TARGET['database_id'])] = {**TARGET, 'account_id': account, 'database_name': name}
        if self.fail_create:
            raise OSError('lost response')
        return self.store[(account, TARGET['database_id'])]

    def get(self, account, db_id):
        if self.fail_read:
            raise OSError('read failed')
        return self.store.get((account, db_id))

    def delete(self, account, db_id):
        self.deletes += 1
        del self.store[(account, db_id)]
        if self.fail_delete:
            raise OSError('lost delete response')


class LifecycleTest(unittest.TestCase):
    def setUp(self):
        self.store = {}
        self.operator = Provider(self.store)
        self.verifier = Provider(self.store)

    def test_create_and_independent_teardown(self):
        receipt = lifecycle.provision(self.operator, TARGET)
        lifecycle.teardown(self.operator, self.verifier, receipt)
        self.assertEqual(self.store, {})
        self.assertEqual(self.operator.deletes, 1)

    def test_lost_create_requires_reconciliation_without_retry_or_delete(self):
        self.operator.fail_create = True
        with self.assertRaises(OSError):
            lifecycle.provision(self.operator, TARGET)
        with self.assertRaises(lifecycle.LifecycleError):
            lifecycle.provision(self.operator, TARGET)
        self.assertEqual(self.operator.deletes, 0)
        self.assertEqual(len(self.store), 1)

    def test_wrong_identity_never_deletes(self):
        self.store[(TARGET['account_id'], TARGET['database_id'])] = {**TARGET, 'database_name': 'other'}
        with self.assertRaises(lifecycle.LifecycleError):
            lifecycle.teardown(self.operator, self.verifier, TARGET)
        self.assertEqual(self.operator.deletes, 0)

    def test_verifier_failure_does_not_claim_absence(self):
        lifecycle.provision(self.operator, TARGET)
        self.verifier.fail_read = True
        with self.assertRaises(OSError):
            lifecycle.teardown(self.operator, self.verifier, TARGET)
        self.assertEqual(self.operator.deletes, 1)

    def test_same_verifier_rejected_before_deletion(self):
        lifecycle.provision(self.operator, TARGET)
        with self.assertRaises(lifecycle.LifecycleError):
            lifecycle.teardown(self.operator, self.operator, TARGET)
        self.assertEqual(self.operator.deletes, 0)

    def test_nonempty_verifier_readback_is_not_absence(self):
        lifecycle.provision(self.operator, TARGET)
        self.verifier.get = lambda *_: dict(TARGET)
        with self.assertRaises(lifecycle.LifecycleError):
            lifecycle.teardown(self.operator, self.verifier, TARGET)

    def test_invalid_target_prevents_mutation(self):
        with self.assertRaises(ValueError):
            lifecycle.provision(self.operator, {**TARGET, 'r2_enabled': True})
        self.assertEqual(self.store, {})

    def test_account_mismatch_never_deletes(self):
        self.store[(TARGET['account_id'], TARGET['database_id'])] = {**TARGET, 'account_id': 'b' * 32}
        with self.assertRaises(lifecycle.LifecycleError):
            lifecycle.teardown(self.operator, self.verifier, TARGET)
        self.assertEqual(self.operator.deletes, 0)

    def test_id_mismatch_never_deletes(self):
        self.store[(TARGET['account_id'], TARGET['database_id'])] = {**TARGET, 'database_id': '22222222-2222-2222-2222-222222222222'}
        with self.assertRaises(lifecycle.LifecycleError):
            lifecycle.teardown(self.operator, self.verifier, TARGET)
        self.assertEqual(self.operator.deletes, 0)

    def test_account_scoping_and_collision_refusal(self):
        other = {**TARGET, 'account_id': 'b' * 32}
        self.store[(other['account_id'], other['database_id'])] = other
        lifecycle.provision(self.operator, TARGET)
        with self.assertRaises(ValueError):
            self.operator.create(TARGET['account_id'], 'different-name')
        lifecycle.teardown(self.operator, self.verifier, TARGET)
        self.assertEqual(self.store, {(other['account_id'], other['database_id']): other})

    def test_ambiguous_delete_requires_read_only_reconciliation(self):
        lifecycle.provision(self.operator, TARGET)
        self.operator.fail_delete = True
        with self.assertRaises(OSError):
            lifecycle.teardown(self.operator, self.verifier, TARGET)
        lifecycle.confirm_absent(self.verifier, TARGET)
        self.assertEqual(self.operator.deletes, 1)
        self.verifier.fail_read = True
        with self.assertRaises(OSError):
            lifecycle.confirm_absent(self.verifier, TARGET)
        self.assertEqual(self.operator.deletes, 1)
