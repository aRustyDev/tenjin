"""Pinned client over the isolated Gateway. No delivery or object operations."""
import os
from urllib.parse import urlsplit

import mlflow
from mlflow import MlflowClient
from mlflow.exceptions import MlflowException

url = os.environ["TENJIN_URL"]
assert mlflow.__version__ == "3.18.0" and urlsplit(url).hostname == "127.0.0.1"
client = MlflowClient(tracking_uri=url, registry_uri=url)
name = "registry-fixture"
renamed = "registry-renamed"
client.create_registered_model(name)
client.update_registered_model(name, description="local model")
client.set_registered_model_tag(name, "owner.team", "fixture")
model = client.get_registered_model(name)
assert model.description == "local model" and model.tags["owner.team"] == "fixture"
client.delete_registered_model_tag(name, "owner.team")
assert "owner.team" not in client.get_registered_model(name).tags


def create(target):
    return client.create_model_version(target, "runs:/run/lost", run_id="run", await_creation_for=0)


assert str(create(name).version) == "1"
client.update_model_version(name, "1", description="local version")
client.set_model_version_tag(name, "1", "env.name", "stage")
version = client.get_model_version(name, "1")
assert version.description == "local version" and version.tags["env.name"] == "stage"
client.set_registered_model_alias(name, "stable", "1")
assert client.get_model_version_by_alias(name, "stable").name == name
# MlflowClient discards the store's rename return in 3.18.0.
client.rename_registered_model(name, renamed)
assert client.get_registered_model(renamed).description == "local model"
assert client.get_model_version_by_alias(renamed, "stable").tags["env.name"] == "stage"
client.delete_model_version_tag(renamed, "1", "env.name")
assert "env.name" not in client.get_model_version(renamed, "1").tags
client.delete_registered_model_alias(renamed, "stable")
assert str(create(renamed).version) == "2"
page = client.search_model_versions(f"name = '{renamed}'", max_results=1,
                                    order_by=["version_number ASC"])
assert [str(v.version) for v in page] == ["1"] and page.token
second = client.search_model_versions(f"name = '{renamed}'", max_results=1,
                                      order_by=["version_number ASC"], page_token=page.token)
assert [str(v.version) for v in second] == ["2"] and not second.token
assert len(client.search_model_versions("run_id = 'run'")) == 2
client.delete_model_version(renamed, "2")
try:
    client.get_model_version(renamed, "2")
except MlflowException as exc:
    assert exc.error_code == "RESOURCE_DOES_NOT_EXIST"
else:
    raise AssertionError("deleted version remained visible")
assert str(create(renamed).version) == "3"
client.delete_registered_model(renamed)
assert not client.search_model_versions(f"name = '{renamed}'")
print("PASS MLflow 3.18.0 Registry model/version CRUD, tags, alias, rename and scoped pages")
