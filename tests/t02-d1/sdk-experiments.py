"""Pinned local MLflow client against the private Gateway and Core fixture."""
import os
from urllib.parse import urlsplit

from mlflow import MlflowClient, __version__
from mlflow.entities import ViewType
from mlflow.exceptions import MlflowException

url = os.environ["TENJIN_URL"]
assert urlsplit(url).hostname in {"localhost", "127.0.0.1", "::1"}
assert __version__ == "3.18.0"
client = MlflowClient(tracking_uri=url)


def rejects(code, operation, *args):
    try:
        operation(*args)
    except MlflowException as exc:
        assert exc.error_code == code, exc.error_code
    else:
        raise AssertionError(f"Expected {code} for {operation.__name__}")


eid = client.create_experiment("original")
client.set_experiment_tag(eid, "region", "north")
client.set_experiment_tag(eid, "keep", "stable")
client.rename_experiment(eid, "café")
assert client.get_experiment_by_name("original") is None
assert client.get_experiment_by_name("café").experiment_id == eid
exp = client.get_experiment(eid)
assert exp.creation_time > 0 and exp.last_update_time >= exp.creation_time
assert exp.tags == {"region": "north", "keep": "stable"}
other = client.create_experiment("original")
rejects("RESOURCE_ALREADY_EXISTS", client.rename_experiment, other, "café")
assert client.get_experiment(other).name == "original"
first = client.search_experiments(order_by=["name ASC"], max_results=1)
assert [e.experiment_id for e in first] == [eid] and first.token
second = client.search_experiments(order_by=["name ASC"], max_results=1, page_token=first.token)
assert [e.experiment_id for e in second] == [other] and not second.token
assert [e.experiment_id for e in client.search_experiments(filter_string="tags.region = 'north'")] == [eid]
client.delete_experiment_tag(eid, "region")
rejects("RESOURCE_DOES_NOT_EXIST", client.delete_experiment_tag, eid, "region")
assert not client.search_experiments(filter_string="tags.region = 'north'")
client.delete_experiment(eid)
rejects("RESOURCE_DOES_NOT_EXIST", client.delete_experiment, eid)
assert client.get_experiment(eid).lifecycle_stage == "deleted"
assert client.get_experiment_by_name("café").lifecycle_stage == "deleted"
assert [e.experiment_id for e in client.search_experiments()] == [other]
deleted = client.search_experiments(view_type=ViewType.DELETED_ONLY, filter_string="name = 'café'")
assert [e.experiment_id for e in deleted] == [eid]
assert deleted[0].tags == {"keep": "stable"}
assert len(client.search_experiments(view_type=ViewType.ALL)) == 2
rejects("INVALID_PARAMETER_VALUE", client.create_run, eid)
rejects("INVALID_PARAMETER_VALUE", client.set_experiment_tag, eid, "keep", "altered")
rejects("INVALID_PARAMETER_VALUE", client.delete_experiment_tag, eid, "keep")
client.restore_experiment(eid)
rejects("RESOURCE_DOES_NOT_EXIST", client.restore_experiment, eid)
assert client.get_experiment(eid).tags == {"keep": "stable"}
assert client.get_experiment(eid).lifecycle_stage == "active"
assert not client.search_experiments(view_type=ViewType.DELETED_ONLY)
print("PASS pinned SDK experiment lifecycle, Unicode pagination, scoped search, tags and deleted-parent denial")
