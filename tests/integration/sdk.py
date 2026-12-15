import json
import os
import pathlib
import sys
import tempfile
import hashlib

if os.environ.get('TENJIN_DISABLE_REDIRECTS') == '1':
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / 'p06'))
    from no_redirect import install
    install()

import mlflow
from mlflow import MlflowClient

assert mlflow.__version__ == '3.18.0'
client = MlflowClient(tracking_uri=os.environ['MLFLOW_TRACKING_URI'])
if sys.argv[1] == 'create':
    experiment = client.create_experiment('integrated-tracking')
    run = client.create_run(experiment, tags={'origin': 'integrated'})
    client.log_param(run.info.run_id, 'fixture', 'combined')
    print(json.dumps({'experiment': experiment, 'run': run.info.run_id, 'uri': run.info.artifact_uri}))
else:
    run_id, experiment = sys.argv[2:]
    recovery = sys.argv[1] == 'recovery'
    run = client.get_run(run_id)
    assert run.info.artifact_uri == f'mlflow-artifacts:/experiments/{experiment}/runs/{run_id}/artifacts'
    assert run.data.params['fixture'] == 'combined'
    with tempfile.TemporaryDirectory() as directory:
        source = pathlib.Path(directory) / 'sample.txt'
        source.write_bytes(b'integrated tracking and transfer bytes')
        if recovery:
            try:
                client.log_artifact(run_id, str(source), 'recovery')
            except Exception:
                pass
            else:
                raise AssertionError('lost completion reply must fail the first SDK attempt')
            client.log_artifact(run_id, str(source), 'recovery')
            print('PASS SDK retry created a new reservation')
            sys.exit(0)
        client.log_artifact(run_id, str(source), 'nested')
        target = pathlib.Path(directory) / 'download'
        target.mkdir()
        result = pathlib.Path(client.download_artifacts(run_id, 'nested/sample.txt', str(target)))
        assert result.read_bytes() == source.read_bytes()
        if os.environ.get('P03_LARGE') == '1':
            for size in (0, 128 * 1024 * 1024):
                source = pathlib.Path(directory) / f'p03-{size}.bin'
                chunk = bytes(range(256)) * 4096
                with source.open('wb') as handle:
                    for _ in range(size // len(chunk)):
                        handle.write(chunk)
                client.log_artifact(run_id, str(source), 'p03')
                result = pathlib.Path(client.download_artifacts(run_id, 'p03/' + source.name, str(target)))
                def digest(path):
                    sha = hashlib.sha256()
                    with path.open('rb') as handle:
                        for part in iter(lambda: handle.read(1024 * 1024), b''):
                            sha.update(part)
                    return sha.hexdigest()
                assert digest(source) == digest(result)
                print(f'PASS P03 {size} bytes sha256 {digest(source)}')
    print('PASS SDK run-created artifact URI direct upload and download')
