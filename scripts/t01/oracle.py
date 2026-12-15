#!/usr/bin/env python3
"""Capture stable lineage relationships from the pinned local MLflow server."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time

import mlflow
import requests
from mlflow import MlflowClient
from mlflow.entities import Dataset, DatasetInput, InputTag, LoggedModelOutput


def capture():
    assert mlflow.__version__ == '3.18.0'
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    url = f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(prefix='tenjin-t01-') as scratch:
        env = os.environ.copy()
        env['MLFLOW_SERVER_ENABLE_JOB_EXECUTION'] = 'false'
        with open(Path(scratch) / 'server.log', 'w+') as log:
            server = subprocess.Popen([sys.executable, '-m', 'mlflow', 'server', '--host', '127.0.0.1', '--port', str(port), '--workers', '1', '--backend-store-uri', f'sqlite:///{scratch}/state.db', '--default-artifact-root', Path(scratch, 'artifacts').as_uri()], env=env, stdout=log, stderr=subprocess.STDOUT)
            try:
                for _ in range(120):
                    if server.poll() is not None:
                        raise RuntimeError('MLflow server exited before readiness')
                    try:
                        if requests.get(url + '/health', timeout=1).ok:
                            break
                    except requests.RequestException:
                        pass
                    time.sleep(.5)
                else:
                    raise TimeoutError('MLflow server was not ready')
                client = MlflowClient(tracking_uri=url, registry_uri=url)
                experiment = client.create_experiment('t01-experiment')
                run = client.create_run(experiment)
                dataset = Dataset('t01-dataset', '12345678', 'code', '{"uri":"synthetic"}')
                client.log_inputs(run.info.run_id, datasets=[DatasetInput(dataset, [InputTag('mlflow.data.context', 'training')])])
                model = client.create_logged_model(experiment, name='t01-logged-model', source_run_id=run.info.run_id)
                client.log_outputs(run.info.run_id, [LoggedModelOutput(model.model_id, 0)])
                client.create_registered_model('t01-registry')
                version = client.create_model_version('t01-registry', source=model.artifact_location, run_id=run.info.run_id, model_id=model.model_id)
                loaded_run = client.get_run(run.info.run_id)
                loaded_model = client.get_logged_model(model.model_id)
                loaded_version = client.get_model_version('t01-registry', version.version)
                raw_version = requests.get(url + '/api/2.0/mlflow/model-versions/get', params={'name': 't01-registry', 'version': version.version}, timeout=10)
                raw_version.raise_for_status()
                raw_model_id = raw_version.json()['model_version'].get('model_id')
                empty_page = client.search_experiments(filter_string="name = 't01-no-such-experiment'")
                assert list(empty_page) == []
                assert loaded_run.inputs.dataset_inputs[0].dataset.name == 't01-dataset'
                assert loaded_run.inputs.dataset_inputs[0].dataset.digest == '12345678'
                assert loaded_model.source_run_id == run.info.run_id
                assert loaded_version.run_id == run.info.run_id
                assert loaded_run.outputs.model_outputs[0].model_id == model.model_id
                model_link = 'logged-model' if loaded_version.model_id == model.model_id else None
                return {'sdk': '3.18.0', 'empty_experiment_search': {'count': 0, 'has_next_page': bool(empty_page.token)}, 'dataset': {'label': 'dataset', 'name': 't01-dataset', 'digest': '12345678'}, 'run': {'label': 'run', 'dataset_input': 'dataset', 'model_output': 'logged-model'}, 'logged_model': {'label': 'logged-model', 'name': 't01-logged-model', 'source_run': 'run'}, 'registry_version': {'label': 'registry-version', 'name': 't01-registry', 'source_run': 'run', 'expected_model': 'logged-model', 'observed_model': model_link, 'raw_model_id_present': bool(raw_model_id), 'raw_model_id_matches': raw_model_id == model.model_id, 'model_link_passed': model_link is not None and raw_model_id == model.model_id}}
            finally:
                server.terminate()
                try:
                    server.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()


if __name__ == '__main__':
    result = capture()
    print(json.dumps(result, indent=2, sort_keys=True))
    if not result['registry_version']['model_link_passed']:
        sys.exit(1)
