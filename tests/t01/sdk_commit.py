"""Pinned SDK client for the local Gateway commit fixture."""
import json
import os
import sys

from mlflow import MlflowClient

fixture = json.load(sys.stdin)
port = fixture['port']
if type(port) is not int or not 0 < port < 65536:
    raise ValueError('Invalid loopback port')
os.environ['MLFLOW_TRACKING_TOKEN'] = fixture['token']
uri = f'http://127.0.0.1:{port}'
client = MlflowClient(tracking_uri=uri, registry_uri=uri)
client.log_param(fixture['run_id'], 'lost-reply', 'accepted')
client.set_tag(fixture['run_id'], 'lost-reply', 'accepted')
client.log_metric(fixture['run_id'], 'lost-reply', 1.5, timestamp=1000, step=7)
