import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts/t01'))
from oracle import direct_identity, model_reference_matches, version_matches


class ModelReferenceTest(unittest.TestCase):
    def test_direct_identity_is_separate_from_source_and_backlink(self):
        source = {'source': 'models:/m-one', 'reverse_tag_matches': True}
        for fields, sdk, expected in (
            ({}, None, 'absent'),
            ({'model_id': 'm-one'}, None, 'partial'),
            ({}, 'm-one', 'partial'),
            ({'model_id': 'm-one'}, 'm-one', 'matched'),
            ({'model_id': 'm-two'}, 'm-one', 'contradictory'),
            ({'model_id': 'm-one'}, 'm-two', 'contradictory'),
            ({'model_id': None}, None, 'contradictory'),
            ({'model_id': ''}, None, 'contradictory'),
        ):
            with self.subTest(fields=fields, sdk=sdk):
                self.assertEqual(direct_identity({**source, **fields}, sdk, 'm-one'), expected)

    def test_same_run_cannot_substitute_another_registry_version(self):
        created = SimpleNamespace(name='registry', version='2')
        raw = {'name': 'registry', 'version': 2}
        self.assertTrue(version_matches(raw, created, created))
        for other in (dict(raw, version=1), dict(raw, name='other')):
            with self.subTest(other=other):
                sdk = SimpleNamespace(**other)
                self.assertFalse(version_matches(other, created, created))
                self.assertFalse(version_matches(raw, sdk, created))
                self.assertFalse(version_matches(other, sdk, created))

    def test_conflicting_direct_identifiers_override_matching_sources(self):
        source = 'models:/m-one'
        for raw, sdk, expected in (
            (None, None, True),
            ('m-one', None, True),
            (None, 'm-one', True),
            ('m-one', 'm-one', True),
            ('m-other', 'm-one', False),
            ('m-one', 'm-other', False),
            ('m-other', 'm-other', False),
            (None, 'm-other', False),
            ('m-other', None, False),
            ('', 'm-one', False),
            ('m-one', '', False),
        ):
            with self.subTest(raw=raw, sdk=sdk):
                self.assertEqual(
                    model_reference_matches(source, source, 'm-one', raw_id=raw, sdk_id=sdk),
                    expected,
                )

    def test_requires_both_sources_to_match_the_allocated_model(self):
        self.assertTrue(model_reference_matches('models:/m-one', 'models:/m-one', 'm-one'))
        self.assertFalse(model_reference_matches('models:/m-other', 'models:/m-one', 'm-one'))
        self.assertFalse(model_reference_matches('models:/m-one', 'models:/m-other', 'm-one'))
        self.assertFalse(model_reference_matches('models:/m-one/path', 'models:/m-one/path', 'm-one'))


if __name__ == '__main__':
    unittest.main()
