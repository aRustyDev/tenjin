import os
from mlflow import MlflowClient
from mlflow.exceptions import MlflowException

client = MlflowClient(tracking_uri=os.environ['TENJIN_URL'])
if os.environ.get('TENJIN_MANY'):
    token = None
    found = []
    while True:
        page = client.search_runs(['a'], max_results=1000, page_token=token)
        found.extend((run.info.run_id, run.info.start_time) for run in page)
        token = page.token
        if not token:
            break
    assert len(found) == 27 and len({run_id for run_id, _ in found}) == 27
    assert found == sorted(found, key=lambda run: (-run[1], run[0]))
    print('PASS stock SDK traverses bounded pages')
    raise SystemExit(0)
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
