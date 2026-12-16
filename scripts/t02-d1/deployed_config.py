#!/usr/bin/env python3
"""Prepare private deployed T02 Worker configurations without deploying them."""
import argparse
import json
from pathlib import Path
import runner


def configurations(target, receipt):
    runner.check_receipt(target, receipt)
    suffix = target['database_id'].replace('-', '')[:12]
    core_name = 'tenjin-t02-core-' + suffix
    gateway_name = 'tenjin-t02-gateway-' + suffix
    common = {'account_id': target['account_id'], 'compatibility_date': '2026-12-06',
              'workers_dev': False, 'preview_urls': False,
              'observability': {'enabled': True, 'traces': {'enabled': True}}}
    core = dict(common, name=core_name, main=str(runner.ROOT / 'workers/core/index.mjs'),
                d1_databases=[{'binding': 'DB', 'database_name': target['database_name'],
                               'database_id': target['database_id']}])
    gateway = dict(common, name=gateway_name, main=str(runner.ROOT / 'workers/gateway/index.mjs'),
                   services=[{'binding': 'CORE', 'service': core_name}])
    return core, gateway


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--config', type=Path, required=True)
    p.add_argument('--d1-info', type=Path, required=True)
    p.add_argument('--output-directory', type=Path, required=True)
    args = p.parse_args()
    core, gateway = configurations(json.loads(args.config.read_text()), json.loads(args.d1_info.read_text()))
    args.output_directory.mkdir(mode=0o700, parents=False, exist_ok=False)
    for name, config in [('core.json', core), ('gateway.json', gateway)]:
        path = args.output_directory / name
        with path.open('x') as output:
            json.dump(config, output, indent=2)
            output.write('\n')
        path.chmod(0o600)
    print('Prepared private deployment configurations; no resources created.')


if __name__ == '__main__':
    main()
