import os
import pathlib
import sys
import tempfile
from mlflow.store.artifact.http_artifact_repo import HttpArtifactRepository

repo = HttpArtifactRepository(sys.argv[1] + '/api/2.0/mlflow-artifacts/artifacts/experiments/alpha/runs/run1/artifacts')
with tempfile.TemporaryDirectory() as folder:
    source = pathlib.Path(folder) / 'report.html'
    source.write_bytes((pathlib.Path(__file__).resolve().parents[2] / 'fixtures/shared/synthetic-report.html').read_bytes())
    if len(sys.argv) > 3 and sys.argv[3] == 'download':
        result = pathlib.Path(repo.download_artifacts(sys.argv[2] + '/report.html', folder))
        assert result.read_bytes() == source.read_bytes()
        print('PASS pinned SDK recovered report download')
        sys.exit(0)
    try:
        repo._try_multipart_upload(str(source), sys.argv[2])
    except Exception:
        print('PASS pinned SDK attempted abort after failed completion')
    else:
        raise AssertionError('SDK upload must fail on injected publication failure')
