import os
import pathlib
import sys
import tempfile
from mlflow.store.artifact.http_artifact_repo import HttpArtifactRepository

repo = HttpArtifactRepository(sys.argv[1] + '/api/2.0/mlflow-artifacts/artifacts/experiments/alpha/runs/run1/artifacts')
with tempfile.TemporaryDirectory() as folder:
    source = pathlib.Path(folder) / 'report.html'
    source.write_bytes(b'synthetic report')
    try:
        repo._try_multipart_upload(str(source), 'model')
    except Exception:
        print('PASS pinned SDK attempted abort after failed completion')
    else:
        raise AssertionError('SDK upload must fail on injected publication failure')
