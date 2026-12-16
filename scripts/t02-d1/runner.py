#!/usr/bin/env python3
"""Build local Wrangler configs after checking a read-only D1 identity receipt.

This program never runs Wrangler, provisions resources, or contacts Cloudflare.
"""
import argparse
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
spec = importlib.util.spec_from_file_location('preflight', HERE / 'preflight.py')
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


def check_receipt(config, receipt):
    preflight.inspect_config(config)
    if not isinstance(receipt, dict):
        raise ValueError('D1 info receipt must be an object')
    if receipt.get('uuid') != config['database_id'] or receipt.get('name') != config['database_name']:
        raise ValueError('D1 info name or UUID differs from the approved target')
    # The D1 info response does not itself attest the caller account.
    # The caller must obtain it with CLOUDFLARE_ACCOUNT_ID set to the approved account.


def configurations(config):
    core = {'name': 'tenjin-t02-core-local', 'main': str(ROOT / 'workers/core/index.mjs'),
            'account_id': config['account_id'], 'compatibility_date': '2026-12-06',
            'd1_databases': [{'binding': 'DB', 'database_name': config['database_name'],
                              'database_id': config['database_id'], 'remote': True}]}
    gateway = {'name': 'tenjin-t02-gateway-local', 'main': str(ROOT / 'workers/gateway/index.mjs'),
               'account_id': config['account_id'], 'compatibility_date': '2026-12-06',
               'services': [{'binding': 'CORE', 'service': core['name']}]}
    return core, gateway


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--d1-info', type=Path, required=True)
    parser.add_argument('--output-directory', type=Path, required=True)
    args = parser.parse_args()
    try:
        config = json.loads(args.config.read_text())
        receipt = json.loads(args.d1_info.read_text())
        check_receipt(config, receipt)
        core, gateway = configurations(config)
        args.output_directory.mkdir(mode=0o700, parents=False, exist_ok=False)
        for name, data in [('core.json', core), ('gateway.json', gateway)]:
            path = args.output_directory / name
            with path.open('x') as f:
                json.dump(data, f, indent=2)
                f.write('\n')
            path.chmod(0o600)
        print('Prepared local gateway and core configs. No remote access attempted.')
    except (ValueError, OSError, TypeError) as exc:
        print('runner preparation failed:', str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
