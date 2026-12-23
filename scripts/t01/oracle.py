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


def model_reference_matches(raw_source, sdk_source, model_id, *, raw_id=None, sdk_id=None):
    """Both Registry read paths must address the exact locally allocated model."""
    expected = f'models:/{model_id}'
    # The pinned server can omit both direct IDs. A matching URI cannot
    # override a conflicting identifier returned by either reader.
    return (bool(model_id) and raw_source == expected and sdk_source == expected
            and raw_id in (None, model_id) and sdk_id in (None, model_id))


def direct_identity(raw, sdk_id, expected):
    """Classify a direct field without inferring it from a URI or backlink."""
    if not isinstance(expected, str) or not expected:
        raise ValueError('expected a model identifier')
    if ('model_id' in raw and raw['model_id'] != expected) or sdk_id not in (None, expected):
        return 'contradictory'
    if 'model_id' not in raw and sdk_id is None:
        return 'absent'
    if raw.get('model_id') == sdk_id == expected:
        return 'matched'
    return 'partial'


def version_matches(raw, sdk, created):
    """The two versions share a run and a backlink. Require the requested row."""
    return (raw.get('name') == sdk.name == created.name
            and str(raw.get('version')) == str(sdk.version) == str(created.version))


def capture():
    assert mlflow.__version__ == '3.18.0'
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    url = f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(prefix='tenjin-t01-') as scratch:
        env = {'PATH': os.environ['PATH'], 'HOME': scratch, 'NO_PROXY': '127.0.0.1',
               'MLFLOW_SERVER_ENABLE_JOB_EXECUTION': 'false', 'MLFLOW_ENABLE_TELEMETRY': 'false',
               'MLFLOW_DISABLE_AGENT_HINT': '1'}
        session = requests.Session()
        session.trust_env = False
        with open(Path(scratch) / 'server.log', 'w+') as log:
            server = subprocess.Popen([sys.executable, '-m', 'mlflow', 'server', '--host', '127.0.0.1', '--port', str(port), '--workers', '1', '--backend-store-uri', f'sqlite:///{scratch}/state.db', '--default-artifact-root', Path(scratch, 'artifacts').as_uri()], env=env, stdout=log, stderr=subprocess.STDOUT)
            try:
                for _ in range(120):
                    if server.poll() is not None:
                        raise RuntimeError('MLflow server exited before readiness')
                    try:
                        if session.get(url + '/health', timeout=1).ok:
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
                artifact_version = client.create_model_version('t01-registry', source=model.artifact_location, run_id=run.info.run_id, model_id=model.model_id)
                source = f'models:/{model.model_id}'
                version = client.create_model_version('t01-registry', source=source, run_id=run.info.run_id, model_id=model.model_id)
                other = client.create_logged_model(experiment, name='t01-other-model', source_run_id=run.info.run_id)
                loaded_run = client.get_run(run.info.run_id)
                loaded_model = client.get_logged_model(model.model_id)
                loaded_version = client.get_model_version('t01-registry', version.version)
                raw_version = session.get(url + '/api/2.0/mlflow/model-versions/get', params={'name': 't01-registry', 'version': version.version}, timeout=10)
                raw_version.raise_for_status()
                raw = raw_version.json()['model_version']
                assert version_matches(raw, loaded_version, version)
                raw_model_id = raw.get('model_id')
                direct = direct_identity(raw, loaded_version.model_id, model.model_id)
                assert direct != 'contradictory'
                assert loaded_model.model_id == model.model_id != other.model_id
                artifact = client.get_model_version('t01-registry', artifact_version.version)
                raw_artifact = session.get(url + '/api/2.0/mlflow/model-versions/get', params={'name': 't01-registry', 'version': artifact_version.version}, timeout=10)
                raw_artifact.raise_for_status()
                assert version_matches(raw_artifact.json()['model_version'], artifact, artifact_version)
                assert str(version.version) != str(artifact_version.version)
                assert artifact.source == raw_artifact.json()['model_version']['source'] == model.artifact_location
                assert artifact.model_id is None and 'model_id' not in raw_artifact.json()['model_version']
                links = json.loads(loaded_model.tags['mlflow.modelVersions'])
                assert any(item['name'] == 't01-registry' and str(item['version']) == str(version.version) for item in links)
                mismatch = session.post(url + '/api/2.0/mlflow/model-versions/create', json={'name': 't01-registry', 'source': source, 'run_id': run.info.run_id, 'model_id': other.model_id}, timeout=10)
                assert mismatch.status_code == 400 and mismatch.json()['error_code'] == 'INVALID_PARAMETER_VALUE'
                assert len(client.search_model_versions("name = 't01-registry'")) == 2
                assert 'mlflow.modelVersions' not in client.get_logged_model(other.model_id).tags
                empty_page = client.search_experiments(filter_string="name = 't01-no-such-experiment'")
                assert list(empty_page) == []
                assert loaded_run.inputs.dataset_inputs[0].dataset.name == 't01-dataset'
                assert loaded_run.inputs.dataset_inputs[0].dataset.digest == '12345678'
                assert loaded_model.source_run_id == run.info.run_id
                assert loaded_version.run_id == run.info.run_id
                assert loaded_run.outputs.model_outputs[0].model_id == model.model_id
                assert raw['run_id'] == run.info.run_id
                model_link = model_reference_matches(
                    raw['source'], loaded_version.source, model.model_id,
                    raw_id=raw_model_id, sdk_id=loaded_version.model_id,
                )
                return {'sdk': '3.18.0', 'empty_experiment_search': {'count': 0, 'has_next_page': bool(empty_page.token)}, 'dataset': {'label': 'dataset', 'name': 't01-dataset', 'digest': '12345678'}, 'run': {'label': 'run', 'dataset_input': 'dataset', 'model_output': 'logged-model'}, 'logged_model': {'label': 'logged-model', 'name': 't01-logged-model', 'source_run': 'run'}, 'registry_version': {'label': 'registry-version', 'name': 't01-registry', 'source_run': 'run', 'expected_model': 'logged-model', 'observed_model': 'logged-model' if direct == 'matched' else None, 'direct_identity': direct, 'source_kind': 'models-uri', 'reverse_tag_matches': True, 'raw_model_id_present': 'model_id' in raw, 'raw_model_id_matches': raw_model_id == model.model_id, 'sdk_model_id_present': loaded_version.model_id is not None, 'model_link_passed': model_link}, 'artifact_source_control': {'source_matches': True, 'raw_model_id_present': False, 'sdk_model_id_present': False}, 'mismatched_model_control': {'status': 400, 'error_code': 'INVALID_PARAMETER_VALUE', 'version_count_unchanged': True, 'wrong_model_backlink_absent': True}}
            finally:
                session.close()
                server.terminate()
                try:
                    server.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()


if __name__ == '__main__':
    result = capture()
    print(json.dumps(result, indent=2, sort_keys=True))
    if '--require-model-id' in sys.argv and result['registry_version']['direct_identity'] != 'matched':
        sys.exit(1)
    if not result['registry_version']['model_link_passed']:
        sys.exit(1)
