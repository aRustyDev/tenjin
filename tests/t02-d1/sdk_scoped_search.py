"""Child of scoped-search.mjs. Accept one private fixture over stdin, never a token argument."""
import json
import os
import sys
from urllib.parse import urlsplit

from mlflow import MlflowClient
from mlflow.exceptions import RestException

fixture = json.load(sys.stdin)
origin = fixture['url']
endpoint = urlsplit(origin)
if (endpoint.scheme != 'http' or endpoint.hostname != '127.0.0.1' or not endpoint.port
        or origin != f'http://127.0.0.1:{endpoint.port}/'):
    raise ValueError('Only an ephemeral loopback origin is permitted')
os.environ['MLFLOW_TRACKING_TOKEN'] = fixture['token']
client = MlflowClient(tracking_uri=origin, registry_uri=origin)
name = fixture['name']
if client.create_registered_model(name).name != name or client.get_registered_model(name).name != name:
    raise RuntimeError('Registry readback mismatch')

# A private FTS hit must never be mistaken for a working public SDK route.
try:
    client.search_registered_models(max_results=1)
except RestException as error:
    if error.error_code != 'ENDPOINT_NOT_FOUND':
        raise RuntimeError('Unexpected public search rejection') from None
else:
    raise RuntimeError('Public search unexpectedly enabled')
