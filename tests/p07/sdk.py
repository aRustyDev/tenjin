import pathlib
import hashlib
import os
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

    if os.environ.get("P03_LARGE") == "1":
        # Fixed content and distinct hashes make the fixture reproducible.
        for size in (0, 128 * 1024 * 1024):
            src = pathlib.Path(directory) / f"p03-{size}.bin"
            dest = pathlib.Path(directory) / f"p03-{size}.download"
            chunk = bytes(range(256)) * 4096
            with src.open("wb") as handle:
                for _ in range(size // len(chunk)):
                    handle.write(chunk)
            repo.log_artifact(str(src), "proof")
            repo._download_file(f"proof/{src.name}", str(dest))
            def digest(path):
                value = hashlib.sha256()
                with path.open("rb") as handle:
                    for part in iter(lambda: handle.read(1024 * 1024), b""):
                        value.update(part)
                return value.hexdigest()
            assert digest(src) == digest(dest)
            print(f"P03 fixture {size} bytes sha256 {digest(src)}")
