#!/usr/bin/env python3
"""Prepare private deployed T02 Worker configurations without deploying them."""
import argparse
import json
import re
from pathlib import Path
import runner


def configurations(target, receipt):
    runner.check_receipt(target, receipt)
    suffix = target['database_id'].replace('-', '')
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


def fault_configuration(target, receipt, model):
    core, gateway = configurations(target, receipt)
    if not re.fullmatch(r't02-fixture-model-[0-9a-f]{32}', model):
        raise ValueError('invalid fixture model')
    suffix = target['database_id'].replace('-', '')
    fault = {key: core[key] for key in ('account_id', 'compatibility_date', 'workers_dev', 'preview_urls', 'observability', 'd1_databases')}
    fault.update(name='tenjin-t02-fault-' + suffix,
                 main=str(runner.ROOT / 'workers/t02-fault/index.mjs'),
                 vars={'T02_MODEL': model}, services=[{'binding': 'CORE', 'service': core['name']}])
    gateway['services'][0]['service'] = fault['name']
    return core, fault, gateway


def caller_configuration(target, receipt):
    """Local-only caller for the private deployed Gateway service binding."""
    _, gateway = configurations(target, receipt)
    return {'name': 'tenjin-t02-caller-' + target['database_id'].replace('-', ''),
            'account_id': target['account_id'], 'compatibility_date': '2026-12-06',
            'dev': {'ip': '127.0.0.1'},
            'main': str(runner.ROOT / 'workers/t02-caller/index.mjs'),
            'services': [{'binding': 'GATEWAY', 'service': gateway['name'], 'remote': True}]}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--config', type=Path, required=True)
    p.add_argument('--d1-info', type=Path, required=True)
    p.add_argument('--output-directory', type=Path, required=True)
    p.add_argument('--fault-model', help='exact synthetic fixture model name; enables private fault proxy')
    args = p.parse_args()
    target, receipt = json.loads(args.config.read_text()), json.loads(args.d1_info.read_text())
    if args.fault_model:
        core, fault, gateway = fault_configuration(target, receipt, args.fault_model)
        configs = [('core.json', core), ('fault.json', fault), ('gateway.json', gateway)]
    else:
        core, gateway = configurations(target, receipt)
        configs = [('core.json', core), ('gateway.json', gateway)]
    configs.append(('caller.json', caller_configuration(target, receipt)))
    args.output_directory.mkdir(mode=0o700, parents=False, exist_ok=False)
    for name, config in configs:
        path = args.output_directory / name
        with path.open('x') as output:
            json.dump(config, output, indent=2)
            output.write('\n')
        path.chmod(0o600)
    print('Prepared private Worker configurations and a local-only caller; no resources created.')


if __name__ == '__main__':
    main()
