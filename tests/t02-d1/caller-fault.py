"""Exercise a single lost create response with the pinned stock SDK."""

import os
from urllib.parse import urlsplit

from mlflow import MlflowClient
from mlflow.exceptions import MlflowException

url = os.environ["TENJIN_URL"]
assert urlsplit(url).hostname == "127.0.0.1"
client = MlflowClient(tracking_uri=url, registry_uri=url)
run = os.environ["TENJIN_RUN"]
model = os.environ["TENJIN_MODEL"]
source = f"runs:/{run}/lost"

try:
    client.create_model_version(model, source, run_id=run, await_creation_for=0)
except MlflowException as error:
    assert error.error_code == "TEMPORARILY_UNAVAILABLE", error.error_code
else:
    raise AssertionError("the caller unexpectedly received the committed create response")

# Resolve the ambiguity by reading, never reissuing the create.
version = client.get_model_version(model, "1")
assert version.name == model and version.run_id == run and version.source == source
print("PASS stock SDK observed the failed response and read back the committed version")
