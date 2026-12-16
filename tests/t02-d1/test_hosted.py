import importlib.util
import sqlite3
import unittest
from pathlib import Path

path = Path(__file__).resolve().parents[2] / 'scripts/t02-d1/hosted.py'
spec = importlib.util.spec_from_file_location('hosted', path)
hosted = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hosted)


class FakeClient:
    def __init__(self):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.db.execute('PRAGMA foreign_keys=ON')
        self.calls = 0

    def identity(self):
        self.calls += 1

    def query(self, sql):
        try:
            cursor = self.db.execute(sql)
            return [dict(row) for row in cursor.fetchall()]
        except sqlite3.IntegrityError as error:
            if 't02 failure' in str(error):
                raise hosted.InjectedFailure('expected') from error
            raise


class HostedTest(unittest.TestCase):
    def test_bootstrap_witness_and_repeat_rejected(self):
        client = FakeClient()
        try:
            hosted.bootstrap(client, False)
            hosted.witness(client)
            self.assertEqual(client.calls, 2)
            with self.assertRaises(ValueError):
                hosted.bootstrap(client, False)
            with self.assertRaises(ValueError):
                hosted.witness(client)
        finally:
            client.db.close()

    def test_wrong_account_scoped_identity_rejected(self):
        c = {'account_id': 'a'*32, 'database_name': 'tenjin-t02-qual-fixture',
             'database_id': '11111111-1111-1111-1111-111111111111',
             'webhooks_enabled': False, 'r2_enabled': False}
        client = hosted.Client(c, 'synthetic')
        client.request = lambda: {'uuid': '22222222-2222-2222-2222-222222222222', 'name': c['database_name']}
        with self.assertRaises(ValueError):
            client.identity()

    def test_orphaned_index_after_injected_failure_is_detected(self):
        class BrokenIndexClient(FakeClient):
            def query(self, sql):
                try:
                    return super().query(sql)
                except hosted.InjectedFailure:
                    self.db.execute("INSERT INTO registry_search(name,aliases) VALUES ('t02-witness-rejected','')")
                    raise

        client = BrokenIndexClient()
        try:
            hosted.bootstrap(client, False)
            with self.assertRaisesRegex(ValueError, 'rollback verification failed'):
                hosted.witness(client)
            self.assertEqual(client.db.execute("SELECT count(*) FROM sqlite_master WHERE name='t02_inject_failure'").fetchone()[0], 0)
        finally:
            client.db.close()

    def test_trigger_is_one_statement(self):
        sql = 'CREATE TRIGGER t AFTER INSERT ON x BEGIN\n SELECT 1;\n SELECT 2;\nEND;\n'
        self.assertEqual(len(list(hosted.sql_statements(sql))), 1)
