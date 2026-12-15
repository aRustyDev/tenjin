import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/t01'))
from matrix import routes


class MatrixTests(unittest.TestCase):
    def test_complete_unique_matrix_and_contract_fields(self):
        entries = routes()
        self.assertEqual(len(entries), 66)
        self.assertEqual(len({(x['method'], x['path']) for x in entries}), len(entries))
        for entry in entries:
            for key in ('method', 'path', 'request', 'success', 'retry', 'upstream', 'error', 'comparison'):
                self.assertTrue(entry[key], (entry, key))
            self.assertEqual(entry['comparison'], 'pending')

    def test_errors_are_linked_to_observed_cases(self):
        by_route = {(x['method'], x['path']): x for x in routes()}
        self.assertIn('duplicate_experiment', by_route['POST', '/api/2.0/mlflow/experiments/create']['error'])
        self.assertIn('missing_run', by_route['GET', '/api/2.0/mlflow/runs/get']['error'])


if __name__ == '__main__':
    unittest.main()
