"""Pinned SDK client for the local Gateway commit fixture."""
import json
import os
import sys

from mlflow import MlflowClient
from mlflow.exceptions import MlflowException

fixture = json.load(sys.stdin)
port = fixture['port']
if type(port) is not int or not 0 < port < 65536:
    raise ValueError('Invalid loopback port')
os.environ['MLFLOW_TRACKING_TOKEN'] = fixture['token']
uri = f'http://127.0.0.1:{port}'
client = MlflowClient(tracking_uri=uri, registry_uri=uri)
# A disconnected create is ambiguous. Reconcile through the scoped read
# before issuing any other write, without a blind second create.
name = 'lost-create'
try:
    client.create_experiment(name)
except MlflowException:
    recovered = client.get_experiment_by_name(name)
    if recovered is None or recovered.name != name or not recovered.experiment_id:
        raise AssertionError('missing committed experiment')
else:
    raise AssertionError('expected a lost create response')
client.log_param(fixture['run_id'], 'lost-reply', 'accepted')
client.set_tag(fixture['run_id'], 'lost-reply', 'accepted')
client.log_metric(fixture['run_id'], 'lost-reply', 1.5, timestamp=1000, step=7)
