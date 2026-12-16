import importlib.util
import unittest
from pathlib import Path

path = Path(__file__).resolve().parents[2] / 'scripts/t02-d1/preflight.py'
spec = importlib.util.spec_from_file_location('t02_preflight', path)
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


class PreflightTest(unittest.TestCase):
    def setUp(self):
        self.config = {'account_id': 'a' * 32, 'database_name': 'tenjin-t02-qual-fixture',
                       'database_id': '11111111-1111-1111-1111-111111111111',
                       'webhooks_enabled': False, 'r2_enabled': False}

    def test_fresh_migrations_and_rollback(self):
        self.assertEqual(len(preflight.prepare(False)), 5)

    def test_invalid_configuration_denied(self):
        for field, value in [('account_id', 'bad'), ('database_name', 'production'),
                             ('database_id', 'bad'), ('webhooks_enabled', True), ('r2_enabled', True)]:
            with self.subTest(field=field):
                config = dict(self.config, **{field: value})
                with self.assertRaises(ValueError):
                    preflight.inspect_config(config)
        preflight.inspect_config(self.config)

    def test_unknown_field_denied(self):
        with self.assertRaises(ValueError):
            preflight.inspect_config(dict(self.config, secret='must not be included'))


class RunnerTest(unittest.TestCase):
    def test_receipt_and_no_delivery_bindings(self):
        runner_path = path.parents[0] / 'runner.py'
        runner_spec = importlib.util.spec_from_file_location('t02_runner', runner_path)
        runner = importlib.util.module_from_spec(runner_spec)
        runner_spec.loader.exec_module(runner)
        config = {'account_id': 'a' * 32, 'database_name': 'tenjin-t02-qual-fixture',
                  'database_id': '11111111-1111-1111-1111-111111111111',
                  'webhooks_enabled': False, 'r2_enabled': False}
        receipt = {'name': config['database_name'], 'uuid': config['database_id']}
        runner.check_receipt(config, receipt)
        core, gateway = runner.configurations(config)
        self.assertEqual(core['d1_databases'][0]['database_id'], config['database_id'])
        self.assertTrue(core['d1_databases'][0]['remote'])
        self.assertEqual(set(core), {'name', 'main', 'account_id', 'compatibility_date', 'd1_databases'})
        self.assertEqual(gateway['services'][0]['service'], core['name'])
        with self.assertRaises(ValueError):
            runner.check_receipt(config, dict(receipt, uuid='22222222-2222-2222-2222-222222222222'))
        with self.assertRaises(ValueError):
            runner.check_receipt(config, dict(receipt, name='another-database'))


if __name__ == '__main__':
    unittest.main()
