import importlib.util
import sys
import unittest
from pathlib import Path

directory = Path(__file__).resolve().parents[2] / 'scripts/t02-d1'
sys.path.insert(0, str(directory))
spec = importlib.util.spec_from_file_location('deployed_config', directory / 'deployed_config.py')
deployed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deployed)


class DeploymentConfigTest(unittest.TestCase):
    def setUp(self):
        self.target = {'account_id': 'a' * 32, 'database_name': 'tenjin-t02-qual-fixture',
                       'database_id': '11111111-1111-1111-1111-111111111111',
                       'webhooks_enabled': False, 'r2_enabled': False}
        self.receipt = {'name': self.target['database_name'], 'uuid': self.target['database_id']}

    def test_private_graph_and_observability(self):
        core, gateway = deployed.configurations(self.target, self.receipt)
        self.assertEqual(gateway['services'][0]['service'], core['name'])
        self.assertEqual(core['d1_databases'][0]['database_id'], self.target['database_id'])
        for config in (core, gateway):
            self.assertFalse(config['workers_dev'])
            self.assertFalse(config['preview_urls'])
            self.assertTrue(config['observability']['enabled'])
            self.assertTrue(config['observability']['traces']['enabled'])
            self.assertFalse({'r2_buckets', 'queues', 'routes', 'triggers'} & config.keys())

    def test_opt_in_fault_graph_is_private_and_scoped(self):
        model = 't02-fixture-model-' + 'a' * 32
        core, fault, gateway = deployed.fault_configuration(self.target, self.receipt, model)
        self.assertEqual(gateway['services'][0]['service'], fault['name'])
        self.assertEqual(fault['services'][0]['service'], core['name'])
        self.assertEqual(fault['vars']['T02_MODEL'], model)
        self.assertEqual(fault['d1_databases'][0]['database_id'], self.target['database_id'])
        self.assertFalse(fault['workers_dev'])
        self.assertFalse(fault['preview_urls'])
        with self.assertRaises(ValueError):
            deployed.fault_configuration(self.target, self.receipt, 'other')

    def test_invalid_or_enabled_targets_fail(self):
        for key in ('webhooks_enabled', 'r2_enabled'):
            with self.assertRaises(ValueError):
                deployed.configurations(dict(self.target, **{key: True}), self.receipt)
        with self.assertRaises(ValueError):
            deployed.configurations(self.target, dict(self.receipt, uuid='22222222-2222-2222-2222-222222222222'))

    def test_names_use_full_database_identity(self):
        other_id = '11111111-1111-2222-2222-222222222222'
        core, gateway = deployed.configurations(self.target, self.receipt)
        other_core, other_gateway = deployed.configurations(dict(self.target, database_id=other_id), dict(self.receipt, uuid=other_id))
        self.assertNotEqual(core['name'], other_core['name'])
        self.assertNotEqual(gateway['name'], other_gateway['name'])

    def test_local_caller_targets_private_gateway(self):
        caller = deployed.caller_configuration(self.target, self.receipt)
        self.assertEqual(caller['dev'], {'ip': '127.0.0.1'})
        _, gateway = deployed.configurations(self.target, self.receipt)
        self.assertEqual(caller['services'], [{'binding': 'GATEWAY',
                          'service': gateway['name'], 'remote': True}])
        self.assertFalse({'r2_buckets', 'd1_databases', 'queues', 'routes', 'triggers'} & caller.keys())
        with self.assertRaises(ValueError):
            deployed.caller_configuration(dict(self.target, r2_enabled=True), self.receipt)


if __name__ == '__main__':
    unittest.main()
