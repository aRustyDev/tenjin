import hashlib
import importlib.util
import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('fixture_credentials', ROOT / 'scripts/t02-d1/fixture_credentials.py')
fixture_credentials = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture_credentials)


class FixtureCredentialTest(unittest.TestCase):
    def test_scoped_short_lived_credential(self):
        fixture = fixture_credentials.prepare_fixture(now=123456, lifetime_seconds=60)
        db = sqlite3.connect(':memory:')
        try:
            for file in ['schema.sql', 'tracking.sql', 'artifacts.sql', 'registry.sql']:
                db.executescript((ROOT / 'workers/core' / file).read_text())
            with db:
                for sql, params in fixture['statements']:
                    db.execute(sql, params)
            stored = db.execute('SELECT digest,expires_at,revoked FROM credentials').fetchone()
            self.assertEqual(stored, (hashlib.sha256(fixture['token'].encode()).hexdigest(), 123516, 0))
            self.assertEqual(db.execute('SELECT action FROM model_permissions ORDER BY action').fetchall(), [('read',), ('write',)])
            self.assertEqual(db.execute('SELECT count(*) FROM permissions').fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT count(*) FROM experiment_creators').fetchone()[0], 1)
            self.assertNotEqual(fixture['token'], stored[0])
        finally:
            db.close()

    def test_rejects_invalid_expiry(self):
        for lifetime in [0, 901, True, '300']:
            with self.subTest(lifetime=lifetime), self.assertRaises(ValueError):
                fixture_credentials.prepare_fixture(now=1, lifetime_seconds=lifetime)
        with self.assertRaises(ValueError):
            fixture_credentials.prepare_fixture(now=-1)

    def test_unique_secrets_and_scopes(self):
        first = fixture_credentials.prepare_fixture(now=1)
        second = fixture_credentials.prepare_fixture(now=1)
        for key in ['token', 'credential_id', 'model_name']:
            self.assertNotEqual(first[key], second[key])
