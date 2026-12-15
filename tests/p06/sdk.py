"""Exercise stock model resolution, version-bound renewal and real pyfunc loads."""
import hashlib
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlparse, quote

import mlflow
import mlflow.pyfunc
import requests
from mlflow import MlflowClient
from mlflow.store.artifact.models_artifact_repo import ModelsArtifactRepository
from no_redirect import install as install_no_redirect

assert mlflow.__version__ == "3.18.0"
for variable in ("MLFLOW_TRACKING_URI", "MLFLOW_REGISTRY_URI"):
    if urlparse(os.environ[variable]).hostname not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError("P06 requires local tracking and registry endpoints")
client = MlflowClient()
storage_base = os.environ.get('P06_STORAGE_BASE')
bucket = os.environ.get('P06_BUCKET')
if storage_base:
    install_no_redirect()


def check_signed(url):
    parsed = urlparse(url)
    if storage_base:
        base = urlparse(storage_base)
        assert parsed.scheme == base.scheme and parsed.netloc == base.netloc
        assert parsed.path.startswith(base.path.rstrip('/') + '/' + quote(bucket, safe='') + '/generations/')
    else:
        assert parsed.hostname == '127.0.0.1'
name, run_id = sys.argv[1:]
run = client.get_run(run_id)
alias = f"models:/{name}@champion"
v1 = f"models:/{name}/1"
manifest = b"flavors:\n  python_function:\n    loader_module: fixture_model\n    data: data\n"
original = {"MLmodel": manifest, "data/weights.txt": b"3\n"}
replacement = {**original, "data/weights.txt": b"5\n", "data/extra.txt": b"new member\n"}


def digests(files):
    return {relative: hashlib.sha256(data).hexdigest() for relative, data in files.items()}


def download(repo, expected):
    with TemporaryDirectory() as directory:
        path = Path(repo.download_artifacts("", directory))
        observed = {p.relative_to(path).as_posix(): p.read_bytes()
                    for p in path.rglob("*") if p.is_file()}
        assert digests(observed) == digests(expected)


def load(uri, factor):
    with TemporaryDirectory() as directory:
        model = mlflow.pyfunc.load_model(uri, dst_path=directory, suppress_warnings=True)
        assert model.predict([2, 3]) == [2 * factor, 3 * factor]


def issue(repo):
    request = repo.repo._get_presigned_download_url("data/weights.txt")
    check_signed(request.url)
    return requests.get(request.url, headers=request.headers, timeout=5, allow_redirects=False)


with TemporaryDirectory() as directory:
    source = Path(directory)
    (source / "data").mkdir()
    for path, data in original.items():
        (source / path).write_bytes(data)
    client.log_artifacts(run_id, directory, "model")
    assert client.create_registered_model(name).name == name
    assert client.get_registered_model(name).name == name
    first = client.create_model_version(name, f"runs:/{run_id}/model", run_id=run_id)
    assert str(first.version) == "1" and first.run_id == run_id
    assert client.get_model_version(name, "1").source == first.source
    client.set_registered_model_alias(name, "champion", "1")
    load(v1, 3)
    load(alias, 3)

    # Begin one alias load, pin its numeric root and fetch only the manifest.
    active = ModelsArtifactRepository(alias)
    assert str(active.model_version) == "1"
    assert {item.path for item in active.list_artifacts("")} == {"MLmodel", "data"}
    with TemporaryDirectory() as destination:
        assert Path(active.download_artifacts("MLmodel", destination)).read_bytes() == manifest
    signed = active.repo._get_presigned_download_url("data/weights.txt")
    check_signed(signed.url)

    for path in ("data/weights.txt", "data/extra.txt"):
        (source / path).write_bytes(replacement[path])
        client.log_artifact(run_id, str(source / path), "model/data")
    second = client.create_model_version(name, run.info.artifact_uri + "/model", run_id=run_id)
    assert str(second.version) == "2"
    client.set_registered_model_alias(name, "champion", "2")
    assert str(client.get_model_version_by_alias(name, "champion").version) == "2"

    # Advance only the loopback byte origin's clock. No SDK monkeypatch or sleep.
    print("expire", flush=True)
    assert input() == "expired"
    assert requests.get(signed.url, headers=signed.headers, timeout=5, allow_redirects=False).status_code == 403
    renewed = issue(active)
    assert renewed.status_code == 200 and renewed.content == original["data/weights.txt"]
    assert {f.path for f in active.list_artifacts("data")} == {"data/weights.txt"}
    download(active, original)
    download(ModelsArtifactRepository(v1), original)
    download(ModelsArtifactRepository(alias), replacement)
    load(v1, 3)
    load(alias, 5)
    print("PASS MLflow 3.18.0 version/alias loads, expired URL renewal, pinned listing and all digests")
