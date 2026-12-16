import os
from mlflow import MlflowClient
from mlflow.exceptions import MlflowException

client = MlflowClient(tracking_uri=os.environ['TENJIN_URL'])
first = client.search_runs(['a', 'b'], filter_string="tags.region = 'north'", max_results=1)
assert [run.info.run_id for run in first] == ['a1']
assert first.token
second = client.search_runs(['a', 'b'], filter_string="tags.region = 'north'", max_results=1, page_token=first.token)
assert [run.info.run_id for run in second] == ['a2']
assert not second.token
try:
    client.search_runs(['a'], filter_string="tags.region LIKE '%'")
except MlflowException as exc:
    assert exc.error_code == 'INVALID_PARAMETER_VALUE'
else:
    raise AssertionError('unsupported filter was accepted')
print('PASS stock SDK search filter, scope and pagination')
