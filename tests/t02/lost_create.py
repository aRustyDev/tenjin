import os
from mlflow import MlflowClient
from mlflow.exceptions import MlflowException

client = MlflowClient(tracking_uri=os.environ['TENJIN_URL'], registry_uri=os.environ['TENJIN_URL'])
try:
    client.create_registered_model('lost-response')
except MlflowException:
    print('PASS stock SDK reports lost create response')
else:
    raise AssertionError('create unexpectedly succeeded')
