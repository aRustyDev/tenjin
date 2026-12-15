import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/t01'))
from oracle import model_reference_matches


class ModelReferenceTest(unittest.TestCase):
    def test_requires_both_sources_to_match_the_allocated_model(self):
        self.assertTrue(model_reference_matches('models:/m-one', 'models:/m-one', 'm-one'))
        self.assertFalse(model_reference_matches('models:/m-other', 'models:/m-one', 'm-one'))
        self.assertFalse(model_reference_matches('models:/m-one', 'models:/m-other', 'm-one'))
        self.assertFalse(model_reference_matches('models:/m-one/path', 'models:/m-one/path', 'm-one'))


if __name__ == '__main__':
    unittest.main()
