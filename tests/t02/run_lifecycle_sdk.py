"""Pinned local MLflow calls. The parent only supplies a loopback fixture and a synthetic identity."""
import os
from urllib.parse import urlparse

import mlflow
from mlflow import MlflowClient
from mlflow.entities import Metric, Param, RunTag, ViewType
from mlflow.entities.logged_model_status import LoggedModelStatus
from mlflow.exceptions import RestException

uri = os.environ["TENJIN_URL"]
assert urlparse(uri).hostname in ("localhost", "127.0.0.1")
assert mlflow.__version__ == "3.18.0"
client = MlflowClient(tracking_uri=uri)


def blocked(code, call):
    try:
        call()
    except RestException as error:
        assert error.error_code == code, error.error_code
    else:
        raise AssertionError("unexpected success")


run = client.create_run("ex", run_name="original")
rid = run.info.run_id
for _ in range(2):
    client.log_batch(rid, [Metric("score", 0.75, 123, 1)], [Param("kind", "tree")],
                     [RunTag("temporary", "needle")])
blocked("INVALID_PARAMETER_VALUE", lambda: client.log_batch(
    rid, [Metric("other", 1.0, 456, 2)], [Param("kind", "wrong")], [RunTag("undo", "yes")]))
data = client.get_run(rid).data
assert data.metrics == {"score": 0.75}
assert data.params == {"kind": "tree"}
assert "undo" not in data.tags and data.tags["temporary"] == "needle"
client.delete_tag(rid, "temporary")
assert run.data.tags["mlflow.runName"] == "original"
client.set_tag(rid, "mlflow.runName", "tagrename")
assert client.get_run(rid).info.run_name == "tagrename"
client.log_batch(rid, tags=[RunTag("mlflow.runName", "batchrename")])
assert client.get_run(rid).info.run_name == "batchrename"
client.delete_tag(rid, "mlflow.runName")
client.set_tag(rid, "mlflow.runName", "recreated")
assert client.get_run(rid).info.run_name == "recreated"
client.update_run(rid, name="renamed")
client.set_terminated(rid, "FINISHED", end_time=run.info.start_time + 1000)
run = client.get_run(rid)
assert "temporary" not in run.data.tags
assert run.info.run_name == "renamed" and run.data.tags["mlflow.runName"] == "renamed"
assert run.info.status == "FINISHED" and run.info.end_time == run.info.start_time + 1000
client.delete_run(rid)
assert client.get_run(rid).info.lifecycle_stage == "deleted"
assert not client.search_runs(["ex"])
assert [r.info.run_id for r in client.search_runs(["ex"], run_view_type=ViewType.DELETED_ONLY)] == [rid]
blocked("PERMISSION_DENIED", lambda: client.set_tag(rid, "late", "no"))
client.restore_run(rid)
assert client.get_run(rid).info.lifecycle_stage == "active"
print("PASS run metadata, batch rollback and retry, lifecycle and tag deletion", flush=True)

model = client.create_logged_model("ex", name="classifier", source_run_id=rid,
                                   params={"type": "tree"}, tags={"status": "initial"}, model_type="test")
mid = model.model_id
assert model.model_type == "test" and model.tags["status"] == "initial"
client.log_model_params(mid, {"depth": "3"})
blocked("INVALID_PARAMETER_VALUE", lambda: client.log_model_params(mid, {"depth": "4", "undo": "no"}))
client.set_logged_model_tags(mid, {"status": "ready", "remove": "now"})
client.delete_logged_model_tag(mid, "remove")
model = client.finalize_logged_model(mid, LoggedModelStatus.READY)
assert model.status == LoggedModelStatus.READY
assert model.params == {"depth": "3", "type": "tree"}
assert model.tags["status"] == "ready" and "remove" not in model.tags
other = client.create_logged_model("ex", name="other", source_run_id=rid)
page = client.search_logged_models(["ex"], max_results=1)
assert len(page) == 1 and page.token
last = client.search_logged_models(["ex"], max_results=1, page_token=page.token)
assert len(last) == 1 and not last.token
assert {page[0].model_id, last[0].model_id} == {mid, other.model_id}
assert [m.model_id for m in client.search_logged_models(["ex"], filter_string="name = 'classifier'")] == [mid]
blocked("INVALID_PARAMETER_VALUE", lambda: client.search_logged_models(["ex"], max_results=1,
        filter_string="name = 'other'", page_token=page.token))
client.delete_logged_model(other.model_id)
blocked("RESOURCE_DOES_NOT_EXIST", lambda: client.get_logged_model(other.model_id))
assert [m.model_id for m in client.search_logged_models(["ex"])] == [mid]
print("PASS logged-model metadata, immutable params, signed pagination, finalization and soft delete")
