import os
from mlflow import MlflowClient
from mlflow.exceptions import MlflowException

client = MlflowClient(tracking_uri=os.environ['TENJIN_URL'], registry_uri=os.environ['TENJIN_URL'])
try:
    if os.environ.get('TENJIN_CASE') == 'version':
        client.create_model_version('model', 'runs:/run/lost', run_id='run', await_creation_for=0)
    else:
        client.create_registered_model('lost-response')
except MlflowException:
    print('PASS stock SDK reports lost create response')
else:
    raise AssertionError('create unexpectedly succeeded')
