"""T01 upstream lineage probe. Run from a P01 virtualenv, with no credentials."""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import mlflow
from mlflow import MlflowClient
from mlflow.entities import Dataset, DatasetInput
import requests

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = ROOT / "docs/fixtures/t01/lineage-relations.json"
# Only routes exercised by this slice. Retry classes are Gateway policy.
ROUTES = {
    ("POST", "experiments/create"): "create",
    ("POST", "runs/create"): "create",
    ("POST", "runs/log-inputs"): "batch",
    ("POST", "runs/log-parameter"): "set",
    ("GET", "runs/get"): "read",
    ("POST", "logged-models"): "create",
    ("GET", "logged-models/{model_id}"): "read",
    ("POST", "registered-models/create"): "create",
    ("POST", "model-versions/create"): "create",
    ("GET", "model-versions/get"): "read",
}


def require(condition, message):
    if not condition:
        raise AssertionError(message)


@contextmanager
def server():
    with tempfile.TemporaryDirectory(prefix="tenjin-t01-") as folder:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        base = f"http://127.0.0.1:{port}"
        env = dict(PATH=os.environ["PATH"], HOME=folder, NO_PROXY="127.0.0.1",
                   MLFLOW_SERVER_ENABLE_JOB_EXECUTION="false", MLFLOW_ENABLE_TELEMETRY="false")
        with open(Path(folder, "server.log"), "w") as log:
            process = subprocess.Popen([
                sys.executable, "-m", "mlflow", "server", "--host", "127.0.0.1",
                "--port", str(port), "--workers", "1", "--backend-store-uri",
                f"sqlite:///{folder}/state.db", "--default-artifact-root",
                Path(folder, "artifacts").as_uri(),
            ], cwd=folder, env=env, stdout=log, stderr=subprocess.STDOUT)
            try:
                with requests.Session() as session:
                    session.trust_env = False
                    for _ in range(120):
                        require(process.poll() is None, "local MLflow exited")
                        try:
                            if session.get(base + "/health", timeout=1, allow_redirects=False).status_code == 200:
                                break
                        except requests.RequestException:
                            pass
                        time.sleep(0.5)
                    else:
                        raise TimeoutError("local MLflow did not start")
                yield base
            finally:
                process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def capture(base):
    cases = {}
    registry = {}
    send = requests.Session.send
    prefix = "/api/2.0/mlflow/"

    def record(session, request, **kwargs):
        url = urlsplit(request.url)
        require(f"{url.scheme}://{url.netloc}" == base and url.path.startswith(prefix),
                "unexpected SDK destination")
        route = url.path.removeprefix(prefix)
        fields = set(parse_qs(url.query, keep_blank_values=True))
        if request.body:
            fields.update(json.loads(request.body))
        if route.startswith("logged-models/") and route.count("/") == 1:
            require(route == f"logged-models/{model.model_id}", "unexpected logged model path")
            route = "logged-models/{model_id}"
            fields.add("model_id")
        key = (request.method, route)
        require(key in ROUTES, f"unexpected route {key}")
        if key == ("POST", "model-versions/create"):
            require(json.loads(request.body).get("model_id") == model.model_id,
                    "SDK did not send the expected model ID")
        # Even an inherited HTTP proxy must never receive the local fixture.
        kwargs["proxies"] = {}
        response = send(session, request, **kwargs)
        body = response.json()
        if key == ("GET", "model-versions/get"):
            registry["raw_model_id_present"] = "model_id" in body["model_version"]
            registry["raw_model_id_matches"] = body["model_version"].get("model_id") == model.model_id
        code = body.get("error_code")
        if response.status_code == 200:
            require(code is None, "success carried an error")
        else:
            require(code and body.get("message"), "incomplete error")
        row = dict(method=request.method, path=prefix + route, request=sorted(fields),
                   response=sorted(body), status=response.status_code, error=code, retry=ROUTES[key])
        case_key = json.dumps(row, sort_keys=True)
        if response.status_code == 200 and route in ("runs/create", "runs/get"):
            # Keep field names only. Input values and generated IDs stay private.
            row["run_info_fields"] = sorted(body["run"]["info"])
            if route == "runs/get":
                params = body["run"]["data"]["params"]
                require(len(params) == 1, "expected a single parameter")
                row["parameter_fields"] = sorted(params[0])
        cases[case_key] = row
        return response

    with patch.object(requests.Session, "send", record):
        client = MlflowClient(tracking_uri=base, registry_uri=base)
        experiment = client.create_experiment("t01")
        run = client.create_run(experiment, run_name="train").info.run_id
        dataset = Dataset("t01-dataset", "12345678", "code", '{"uri":"synthetic"}')
        client.log_inputs(run, datasets=[DatasetInput(dataset)])
        client.log_param(run, "split", "train")
        model = client.create_logged_model(experiment, name="t01-logged-model", source_run_id=run)
        name = "t01-registry"
        client.create_registered_model(name)
        version = client.create_model_version(name, model.artifact_location, run_id=run,
                                              model_id=model.model_id, await_creation_for=0)
        reader = MlflowClient(tracking_uri=base, registry_uri=base)
        stored = reader.get_run(run)
        logged = reader.get_logged_model(model.model_id)
        registered = reader.get_model_version(name, version.version)
        require(stored.info.run_id == run and stored.info.experiment_id == experiment, "wrong run")
        require([item.dataset for item in stored.inputs.dataset_inputs] == [dataset], "wrong input")
        require(logged.model_id == model.model_id and logged.source_run_id == run
                and logged.experiment_id == experiment and logged.name == "t01-logged-model", "wrong model")
        require(registered.name == name and registered.version == version.version
                and registered.run_id == run and registered.model_id in (None, logged.model_id)
                and registered.source == logged.artifact_location, "broken Registry lineage")
        # In 3.18.0 the Registry accepts model_id but omits it from ModelVersion.
        # Verify the reverse edge independently, in addition to source and run.
        links = json.loads(logged.tags["mlflow.modelVersions"])
        require(len(links) == 1 and links[0]["name"] == name
                and str(links[0]["version"]) == str(registered.version), "wrong reverse link")
        errors = [
            ("GET", "runs/get", {"run_id": "0" * 32}, 404, "RESOURCE_DOES_NOT_EXIST"),
            ("POST", "experiments/create", {"name": "t01"}, 400, "RESOURCE_ALREADY_EXISTS"),
            ("POST", "runs/log-parameter", {"run_id": run, "key": "split", "value": "test"},
             400, "INVALID_PARAMETER_VALUE"),
        ]
        for method, path, fields, status, code in errors:
            kwargs = {"json": fields} if method == "POST" else {"params": fields}
            result = requests.request(method, base + prefix + path, timeout=10, **kwargs)
            require((result.status_code, result.json()["error_code"]) == (status, code), code)
        require(reader.get_run(run).data.params["split"] == "train", "conflict changed parameter")
    require({(r["method"], r["path"].removeprefix(prefix)) for r in cases.values()
             if r["status"] == 200} == set(ROUTES), "route missing")
    return {"mlflow": mlflow.__version__, "upstream": "ba41106d110b67096384da12b6b85473457598db",
            "relationships": {
                "dataset": {"name": dataset.name, "digest": dataset.digest},
                "run": {"dataset_input": "dataset"},
                "logged-model": {"name": logged.name, "source_run": "run",
                                 "versions": ["registry-version"]},
                "registry-version": {
                    "name": registered.name, "expected_model": "logged-model",
                    "observed_model": "logged-model" if registered.model_id == logged.model_id else None,
                    "model_link_passed": registered.model_id == logged.model_id and registry["raw_model_id_matches"],
                    "source_run": "run", "source": "logged-model.artifacts", **registry,
                },
            },
            "cases": [cases[key] for key in sorted(cases)]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--write", action="store_true", help="replace the reviewed upstream snapshot")
    parser.add_argument("--require-model-id", action="store_true",
                        help="also enforce the direct Registry model ID release gate")
    args = parser.parse_args()
    if args.require_model_id and args.write:
        parser.error("verify the frozen evidence before running the direct link gate")
    require(mlflow.__version__ == "3.18.0", "install the P01 lock")
    with server() as uri:
        actual = capture(uri)
    if args.write:
        GOLDEN.write_text(json.dumps(actual, indent=2, sort_keys=True) + "\n")
    else:
        require(actual == json.loads(GOLDEN.read_text()), "lineage or wire matrix changed")
    direct = actual["relationships"]["registry-version"]["model_link_passed"]
    print(f"Recorded {len(ROUTES)} routes, {len(actual['cases'])} cases, direct model link {direct}")
    if args.require_model_id and not direct:
        raise SystemExit("BLOCKED: Registry model_id missing from direct readback")
