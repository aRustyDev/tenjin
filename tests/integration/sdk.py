import json
import os
import pathlib
import sys
import tempfile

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
    run = client.get_run(run_id)
    assert run.info.artifact_uri == f'mlflow-artifacts:/experiments/{experiment}/runs/{run_id}/artifacts'
    assert run.data.params['fixture'] == 'combined'
    with tempfile.TemporaryDirectory() as directory:
        source = pathlib.Path(directory) / 'sample.txt'
        source.write_bytes(b'integrated tracking and transfer bytes')
        client.log_artifact(run_id, str(source), 'nested')
        target = pathlib.Path(directory) / 'download'
        target.mkdir()
        result = pathlib.Path(client.download_artifacts(run_id, 'nested/sample.txt', str(target)))
        assert result.read_bytes() == source.read_bytes()
    print('PASS SDK run-created artifact URI direct upload and download')
