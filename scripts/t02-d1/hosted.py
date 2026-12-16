#!/usr/bin/env python3
"""Bounded D1 API qualification helpers. No operation runs without an explicit subcommand."""
import argparse
import importlib.util
import json
import os
import sqlite3
import sys
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
spec = importlib.util.spec_from_file_location('preflight', HERE / 'preflight.py')
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


class InjectedFailure(Exception):
    pass


class Client:
    def __init__(self, config, token):
        preflight.inspect_config(config)
        if not token:
            raise ValueError('CLOUDFLARE_API_TOKEN is required')
        self.config = config
        self.token = token
        self.base = 'https://api.cloudflare.com/client/v4/accounts/{}/d1/database/{}'.format(
            config['account_id'], config['database_id'])

    def request(self, suffix='', sql=None):
        data = None if sql is None else json.dumps({'sql': sql}).encode()
        request = urllib.request.Request(self.base + suffix, data=data,
            headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'},
            method='GET' if data is None else 'POST')
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                reply = json.load(response)
        except urllib.error.HTTPError as exc:
            try:
                error = json.load(exc)
            except (ValueError, OSError):
                raise ValueError('Cloudflare request failed') from exc
            if any('t02 failure' in str(item.get('message', '')) for item in error.get('errors', [])):
                raise InjectedFailure('expected injected failure') from exc
            raise ValueError('Cloudflare request failed') from exc
        except (urllib.error.URLError, json.JSONDecodeError) as exc:
            raise ValueError('Cloudflare request failed; inspect connectivity and grant') from exc
        if not reply.get('success'):
            if any('t02 failure' in str(item.get('message', '')) for item in reply.get('errors', [])):
                raise InjectedFailure('expected injected failure')
            raise ValueError('Cloudflare rejected D1 request')
        return reply['result']

    def identity(self):
        result = self.request()
        if not isinstance(result, dict) or result.get('uuid') != self.config['database_id'] or result.get('name') != self.config['database_name']:
            raise ValueError('account-scoped D1 name or UUID mismatch')
        return result

    def query(self, sql):
        result = self.request('/query', sql)
        if not isinstance(result, list) or not result or not result[0].get('success'):
            if isinstance(result, list) and any('t02 failure' in str(item.get('error', '')) for item in result):
                raise InjectedFailure('expected injected failure')
            raise ValueError('D1 query failed')
        return result[0].get('results', [])


def sql_statements(text):
    statement = ''
    for line in text.splitlines(keepends=True):
        statement += line
        if sqlite3.complete_statement(statement):
            yield statement
            statement = ''
    if statement.strip():
        raise ValueError('incomplete SQL statement')


def bootstrap(client, lineage):
    client.identity()
    existing = client.query("SELECT count(*) AS n FROM sqlite_master WHERE type IN ('table', 'view', 'trigger') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
    if existing != [{'n': 0}]:
        raise ValueError('database is not empty; refusing bootstrap')
    paths = json.loads((HERE / 'manifest.json').read_text())
    for rel in paths['fresh'] + (paths['lineage'] if lineage else []):
        path = (ROOT / rel).resolve()
        if ROOT not in path.parents or not path.is_file():
            raise ValueError('required migration unavailable: ' + rel)
    # D1 API commits statements independently. A failed bootstrap requires disposal
    # of this dedicated database; never retry into an unexplained partial schema.
    for rel in paths['fresh'] + (paths['lineage'] if lineage else []):
        for sql in sql_statements((ROOT / rel).read_text()):
            client.query(sql)


def witness(client):
    client.identity()
    name = 't02-witness-synthetic'
    count = client.query("SELECT count(*) AS n FROM registered_models WHERE name='" + name + "'")
    if count != [{'n': 0}]:
        raise ValueError('fixture already exists; use a fresh database')
    client.query("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('" + name + "',1,'t02-fixture')")
    checks = [
        "SELECT count(*) AS n FROM registered_models WHERE name='t02-witness-synthetic'",
        "SELECT count(*) AS n FROM registry_search WHERE registry_search MATCH '\"t02-witness-synthetic\"'",
        "SELECT count(*) AS n FROM registry_events WHERE json_extract(payload,'$.name')='t02-witness-synthetic'",
        "SELECT count(*) AS n FROM registry_audit WHERE name='t02-witness-synthetic'",
    ]
    for query in checks:
        if client.query(query) != [{'n': 1}]:
            raise ValueError('transaction projection check failed')
    client.query("CREATE TRIGGER t02_inject_failure BEFORE INSERT ON registry_events BEGIN SELECT RAISE(ABORT,'t02 failure'); END;")
    try:
        try:
            client.query("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('t02-witness-rejected',1,'t02-fixture')")
        except InjectedFailure:
            pass
        else:
            raise ValueError('injected failure unexpectedly succeeded')
    finally:
        client.query('DROP TRIGGER t02_inject_failure;')
    for query in ["SELECT count(*) AS n FROM registered_models WHERE name='t02-witness-rejected'",
                  "SELECT count(*) AS n FROM registry_search WHERE registry_search MATCH '\"t02-witness-rejected\"'",
                  "SELECT count(*) AS n FROM registry_events WHERE json_extract(payload,'$.name')='t02-witness-rejected'",
                  "SELECT count(*) AS n FROM registry_audit WHERE name='t02-witness-rejected'"]:
        if client.query(query) != [{'n': 0}]:
            raise ValueError('rollback verification failed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=['identity', 'bootstrap', 'witness'])
    parser.add_argument('--config', required=True, type=Path)
    parser.add_argument('--lineage', action='store_true')
    args = parser.parse_args()
    try:
        client = Client(json.loads(args.config.read_text()), os.environ.get('CLOUDFLARE_API_TOKEN'))
        if args.operation == 'identity':
            client.identity()
        elif args.operation == 'bootstrap':
            bootstrap(client, args.lineage)
        else:
            witness(client)
        print(json.dumps({'result': 'passed', 'operation': args.operation, 'database_id': client.config['database_id']}))
    except (ValueError, OSError, TypeError, KeyError) as exc:
        print('qualification failed:', str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
