#!/usr/bin/env python3
"""List selected route contracts and clearly label evidence still to collect."""
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / '.agents/plans/tenjin/worker-seams/contracts.md'


def routes():
    content = CONTRACT.read_text().split('## MLflow 3.18.0 public routes', 1)[1].split('## Inventory traceability', 1)[0]
    rows = []
    for line in content.splitlines():
        m = re.fullmatch(r'\| (GET|POST|PATCH|DELETE) `([^`]+)` \| (.*?) \| (.*?) \| (.*?) \|', line)
        if m:
            method, path, request, success, retry = m.groups()
            pinned = {
                ('POST', '/mlflow/experiments/create'): 'P01 duplicate_experiment, 400 RESOURCE_ALREADY_EXISTS',
                ('GET', '/mlflow/runs/get'): 'P01 missing_run, 404 RESOURCE_DOES_NOT_EXIST',
                ('POST', '/mlflow/runs/log-parameter'): 'P01 immutable_parameter, 400 INVALID_PARAMETER_VALUE',
            }.get((method, path), 'route-specific upstream error capture pending')
            rows.append(dict(method=method, path='/api/2.0' + path, request=request, success=success, retry=retry, upstream='protocol definition linked in interface catalog', error=pinned, comparison='pending'))
    rows.insert(0, dict(method='GET', path='/api/3.0/mlflow/server-info', request='none', success='multipart_uploads_enabled, multipart_downloads_enabled, artifacts_presigned_only', retry='read', upstream='docs/fixtures/p01/oracle.json server_info', error='discovery failure captured in P01', comparison='pending'))
    return rows


if __name__ == '__main__':
    print(json.dumps(routes(), indent=2))
