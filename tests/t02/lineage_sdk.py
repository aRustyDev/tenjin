import json
import os
import sys
import requests
from pathlib import Path
from mlflow import MlflowClient
from mlflow.entities import Dataset, DatasetInput, InputTag, LoggedModelOutput

url = os.environ['TENJIN_URL'].rstrip('/')
client = MlflowClient(tracking_uri=url, registry_uri=url)
run = client.get_run('run')
dataset = Dataset('t01-dataset', '12345678', 'code', '{"uri":"synthetic"}')
client.log_inputs(run.info.run_id, datasets=[DatasetInput(dataset, [InputTag('mlflow.data.context', 'training')])])
second = Dataset('t01-second', '12345678', 'code', '{"uri":"second"}')
client.log_inputs(run.info.run_id, datasets=[DatasetInput(second, [InputTag('variant', 'first')]), DatasetInput(Dataset('t01-second', '12345678', 'code', '{"uri":"duplicate"}'), [InputTag('variant', 'duplicate')])])
client.log_inputs(run.info.run_id, datasets=[DatasetInput(Dataset('t01-second', '12345678', 'code', '{"uri":"changed"}'), [InputTag('variant', 'changed')])])
other_run = client.create_run('ex')
client.log_inputs(other_run.info.run_id, datasets=[DatasetInput(Dataset('t01-second', '12345678', 'code', '{"uri":"other"}'), [InputTag('variant', 'other')])])
assert client.get_run(other_run.info.run_id).inputs.dataset_inputs[0].dataset.source == '{"uri":"second"}'
model = client.create_logged_model('ex', name='t01-logged-model', source_run_id='run')
client.log_outputs('run', [LoggedModelOutput(model.model_id, 0)])
print('SEED ' + model.model_id, flush=True)
assert sys.stdin.readline().strip() == 'ready'
client.create_registered_model('model')
artifact_version = client.create_model_version('model', model.artifact_location, run_id='run', model_id=model.model_id, await_creation_for=0)
assert client.get_model_version('model', artifact_version.version).source == model.artifact_location
version = client.create_model_version('model', f'models:/{model.model_id}', run_id='run', model_id=model.model_id, await_creation_for=0)
run = client.get_run('run')
model_read = client.get_logged_model(model.model_id)
version_read = client.get_model_version('model', version.version)
assert len(run.inputs.dataset_inputs) == 2
assert run.inputs.dataset_inputs[1].dataset.name == 't01-second'
assert run.inputs.dataset_inputs[1].dataset.source == '{"uri":"second"}'
assert run.inputs.dataset_inputs[1].tags[0].value == 'first'
assert run.inputs.dataset_inputs[0].dataset.name == 't01-dataset'
assert run.inputs.dataset_inputs[0].dataset.digest == '12345678'
assert run.outputs.model_outputs[0].model_id == model.model_id
assert model_read.source_run_id == 'run'
assert version_read.source == f'models:/{model.model_id}' and version_read.run_id == 'run'
assert version_read.model_id is None
assert json.loads(model_read.tags['mlflow.modelVersions']) == [{'name':'model','version':str(artifact_version.version)}, {'name':'model','version':str(version.version)}]
raw = requests.get(url + '/api/2.0/mlflow/model-versions/get', params={'name':'model','version':version.version}, headers={'authorization':'Bearer '+os.environ['MLFLOW_TRACKING_TOKEN']}, timeout=10).json()['model_version']
assert raw['source'] == version_read.source and 'model_id' not in raw
expected = json.loads((Path(__file__).resolve().parents[2] / 'docs/fixtures/t01/lineage.json').read_text())
assert expected['dataset']['name'] == run.inputs.dataset_inputs[0].dataset.name
assert expected['dataset']['digest'] == run.inputs.dataset_inputs[0].dataset.digest
assert expected['run']['dataset_input'] == 'dataset' and expected['run']['model_output'] == 'logged-model'
assert expected['logged_model']['source_run'] == 'run'
assert expected['registry_version']['source_kind'] == 'models-uri' and expected['registry_version']['model_link_passed']
print('PASS stock SDK lineage, raw Registry URI, and pinned oracle labels', flush=True)
