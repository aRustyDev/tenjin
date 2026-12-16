#!/usr/bin/env python3
"""Offline migration and isolation checks. Never contacts Cloudflare."""
import argparse
import json
import re
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = Path(__file__).with_name('manifest.json')


def inspect_config(config):
    if set(config) != {'account_id', 'database_name', 'database_id', 'webhooks_enabled', 'r2_enabled'}:
        raise ValueError('configuration fields differ from the expected set')
    if not re.fullmatch(r'[0-9a-f]{32}', config['account_id']):
        raise ValueError('invalid account ID')
    if not re.fullmatch(r'tenjin-t02-qual-[a-z0-9-]{6,40}', config['database_name']):
        raise ValueError('database name must be unique and use the qualification prefix')
    if not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', config['database_id']):
        raise ValueError('invalid database ID')
    if config['webhooks_enabled'] is not False or config['r2_enabled'] is not False:
        raise ValueError('webhooks and R2 must be disabled')


def prepare(lineage):
    manifest = json.loads(MANIFEST.read_text())
    paths = manifest['fresh'] + (manifest['lineage'] if lineage else [])
    db = sqlite3.connect(':memory:')
    try:
        db.execute('PRAGMA foreign_keys=ON')
        for rel in paths:
            path = (ROOT / rel).resolve()
            if ROOT not in path.parents or not path.is_file():
                raise ValueError('required migration unavailable: ' + rel)
            db.executescript(path.read_text())
        assert db.execute("SELECT count(*) FROM sqlite_master WHERE name IN ('registry_search','registry_events','webhook_deliveries')").fetchone()[0] == 3
        db.execute("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('synthetic',1,'fixture')")
        assert db.execute("SELECT count(*) FROM registry_events").fetchone()[0] == 1
        assert db.execute("SELECT count(*) FROM registry_search WHERE registry_search MATCH 'synthetic'").fetchone()[0] == 1
        db.execute("CREATE TRIGGER inject_failure BEFORE INSERT ON registry_events BEGIN SELECT RAISE(ABORT,'fixture'); END")
        try:
            db.execute("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('rejected',1,'fixture')")
        except sqlite3.IntegrityError:
            pass
        else:
            raise AssertionError('fault injection did not fail')
        assert db.execute("SELECT count(*) FROM registered_models WHERE name='rejected'").fetchone()[0] == 0
        assert db.execute("SELECT count(*) FROM registry_search WHERE registry_search MATCH 'rejected'").fetchone()[0] == 0
    finally:
        db.close()
    return paths


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, help='optional nonsecret identity metadata JSON')
    parser.add_argument('--lineage', action='store_true', help='require and rehearse the 0005 migration')
    args = parser.parse_args()
    try:
        if args.config:
            inspect_config(json.loads(args.config.read_text()))
        paths = prepare(args.lineage)
        print(json.dumps({'result': 'passed', 'mode': 'offline-sqlite', 'migrations': paths, 'remote_access': False, 'lineage': args.lineage}))
    except (ValueError, OSError, sqlite3.Error, AssertionError, TypeError) as exc:
        print('preflight failed:', str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
