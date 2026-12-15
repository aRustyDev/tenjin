import pathlib
import sys
import tempfile

import mlflow
from mlflow.store.artifact.http_artifact_repo import HttpArtifactRepository

assert mlflow.__version__ == "3.18.0"
base = sys.argv[1]
repo = HttpArtifactRepository(base + "/api/2.0/mlflow-artifacts/artifacts/experiments/alpha/runs/run1/artifacts")
with tempfile.TemporaryDirectory() as directory:
    src = pathlib.Path(directory) / "sample.txt"
    dest = pathlib.Path(directory) / "result.txt"
    src.write_text("isolated artifact bytes")
    if len(sys.argv) > 2 and sys.argv[2] == "discovery-failure":
        try:
            repo.log_artifact(str(src), "nested")
        except Exception:
            pass
        else:
            raise AssertionError("discovery failure must not allow proxy bytes")
        sys.exit(0)
    repo.log_artifact(str(src), "nested")
    assert [(item.path, item.is_dir) for item in repo.list_artifacts("nested")] == [("nested/sample.txt", False)]
    repo._download_file("nested/sample.txt", str(dest))
    assert dest.read_bytes() == src.read_bytes()
