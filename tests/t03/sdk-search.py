import os
from pathlib import Path
from tempfile import TemporaryDirectory
from mlflow import MlflowClient
from mlflow.exceptions import MlflowException

client = MlflowClient(tracking_uri=os.environ['TENJIN_URL'])
def by_label(runs):
    return [(run.data.tags['region'], run.info.start_time) for run in runs]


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
query = {
    'filter_string': "tags.region LIKE 'nor_h'",
    'order_by': ['attributes.start_time ASC'],
}
matched = client.search_runs(['a', 'b'], **query)
assert [run.info.run_id for run in matched] == ['a1', 'a2']
# Compare only the data that the caller is allowed to see in Tenjin.
with TemporaryDirectory(prefix='tenjin-search-oracle-') as scratch:
    oracle_db = Path(scratch) / 'mlflow.sqlite'
    oracle = MlflowClient(tracking_uri=f'sqlite:///{oracle_db}')
    experiment = oracle.create_experiment('authorized')
    for value, start in [('north', 1), ('north', 1), ('south', 2)]:
        oracle.create_run(experiment, start_time=start, tags={'region': value})
    assert by_label(matched) == by_label(oracle.search_runs([experiment], **query))
try:
    client.search_runs(['a'], filter_string="tags.region LIKE 'north%' AND tags.region = 'north'")
except MlflowException as exc:
    assert exc.error_code == 'INVALID_PARAMETER_VALUE'
else:
    raise AssertionError('unsupported compound filter was accepted')
print('PASS stock SDK search filter, scope and pagination')
