import os
from mlflow import MlflowClient
from mlflow.exceptions import MlflowException

client = MlflowClient(tracking_uri=os.environ['TENJIN_URL'])
eid = client.create_experiment('p02-test')
assert client.get_experiment_by_name('p02-test').experiment_id == eid
assert client.get_experiment(eid).name == 'p02-test'
assert client.get_experiment_by_name('p02-missing') is None
run = client.create_run(eid, tags={'origin': 'p02'})
rid = run.info.run_id
assert run.info.artifact_uri == f'mlflow-artifacts:/experiments/{eid}/runs/{rid}/artifacts'
client.log_param(rid, 'color', 'blue')
client.log_metric(rid, 'score', 0.5, timestamp=1000, step=1)
client.set_tag(rid, 'fixture', 'p02')
read = client.get_run(rid)
assert read.data.params['color'] == 'blue'
assert read.data.metrics['score'] == 0.5
assert read.data.tags['fixture'] == 'p02'
assert read.data.tags['origin'] == 'p02'
for operation in (lambda: client.create_experiment('p02-test'), lambda: client.log_param(rid, 'color', 'red')):
    try:
        operation()
        raise AssertionError('Expected SDK error')
    except MlflowException:
        pass
try:
    client.get_run('0' * 32)
    raise AssertionError('Expected missing run error')
except MlflowException as error:
    assert error.error_code == 'RESOURCE_DOES_NOT_EXIST'
print('PASS stock MLflow SDK create experiment and run, log and read, duplicate and immutable parameter')
