import os
import pathlib
import sys
import tempfile
import json
import urllib.request
from google.protobuf.json_format import ParseDict
from mlflow.protos.service_pb2 import ListArtifacts, ListLoggedModelArtifacts
from mlflow.store.artifact.http_artifact_repo import HttpArtifactRepository

repo = HttpArtifactRepository(sys.argv[1] + '/api/2.0/mlflow-artifacts/artifacts/experiments/alpha/runs/run1/artifacts')
with tempfile.TemporaryDirectory() as folder:
    source = pathlib.Path(folder) / 'report.html'
    source.write_bytes((pathlib.Path(__file__).resolve().parents[2] / 'fixtures/shared/synthetic-report.html').read_bytes())
    if len(sys.argv) > 3 and sys.argv[3] == 'download':
        result = pathlib.Path(repo.download_artifacts(sys.argv[2] + '/report.html', folder))
        assert result.read_bytes() == source.read_bytes()
        directory = sys.argv[2]
        routes = [(f'artifacts/list?run_id=run1&path={directory}', ListArtifacts, f'{directory}/report.html')]
        if directory == 'model':
            routes.append(('logged-models/m/artifacts/directories', ListLoggedModelArtifacts, 'report.html'))
        for path, message, expected in routes:
            request = urllib.request.Request(sys.argv[1] + '/api/2.0/mlflow/' + path,
                headers={'Authorization': 'Bearer ' + os.environ['MLFLOW_TRACKING_TOKEN']})
            with urllib.request.urlopen(request, timeout=5) as response:
                listing = ParseDict(json.load(response), message.Response())
            assert len(listing.files) == 1 and listing.files[0].path == expected
            assert not listing.files[0].is_dir and listing.files[0].file_size == source.stat().st_size
        print('PASS pinned SDK recovered report download')
        sys.exit(0)
    try:
        repo._try_multipart_upload(str(source), sys.argv[2])
    except Exception:
        print('PASS pinned SDK attempted abort after failed completion')
    else:
        raise AssertionError('SDK upload must fail on injected publication failure')
