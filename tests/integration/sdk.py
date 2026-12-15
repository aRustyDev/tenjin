import json
import os
import pathlib
import sys
import tempfile
import hashlib
import logging

if os.environ.get('TENJIN_DISABLE_REDIRECTS') == '1':
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / 'p06'))
    from no_redirect import install
    install()

import mlflow
import requests
from mlflow import MlflowClient

assert mlflow.__version__ == '3.18.0'
client = MlflowClient(tracking_uri=os.environ['MLFLOW_TRACKING_URI'])
if sys.argv[1] == 'create':
    experiment = client.create_experiment('integrated-tracking')
    run = client.create_run(experiment, tags={'origin': 'integrated'})
    client.log_param(run.info.run_id, 'fixture', 'combined')
    print(json.dumps({'experiment': experiment, 'run': run.info.run_id, 'uri': run.info.artifact_uri}))
else:
    run_id, experiment = sys.argv[2:]
    recovery = sys.argv[1] == 'recovery'
    run = client.get_run(run_id)
    assert run.info.artifact_uri == f'mlflow-artifacts:/experiments/{experiment}/runs/{run_id}/artifacts'
    assert run.data.params['fixture'] == 'combined'
    with tempfile.TemporaryDirectory() as directory:
        source = pathlib.Path(directory) / 'sample.txt'
        source.write_bytes(b'integrated tracking and transfer bytes')
        if sys.argv[1] == 'interruption':
            # Inject a transport error below the unmodified SDK.
            # SDK exception messages can include signed URLs.
            logging.getLogger('mlflow.store.artifact.http_artifact_repo').disabled = True
            sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / 'p07-r2'))
            from sdk_interruption import InterruptedPart
            source = pathlib.Path(directory) / 'interrupted-sdk.bin'
            source.write_bytes(b'a' * (16 * 1024 * 1024))
            real_put = requests.put
            fault = InterruptedPart(real_put)
            requests.put = fault.put
            try:
                try:
                    client.log_artifact(run_id, str(source), 'sdk-interruption')
                except Exception as error:
                    assert fault.first and fault.fired and fault.yielded and fault.raised, 'planned interruption did not complete'
                    print('PASS SDK reported interrupted part: ' + type(error).__name__)
                else:
                    raise AssertionError('interrupted upload unexpectedly succeeded')
            finally:
                requests.put = real_put
            root_path = f'experiments/{experiment}/runs/{run_id}/artifacts'
            hidden = requests.get(
                os.environ['MLFLOW_TRACKING_URI'] + '/api/2.0/mlflow-artifacts/presigned/' + root_path + '/sdk-interruption/' + source.name,
                headers={'Authorization': 'Bearer ' + os.environ['MLFLOW_TRACKING_TOKEN']}, timeout=10,
            )
            assert hidden.status_code == 404, 'partial artifact became visible'
            print('PASS interrupted upload remains invisible')
            client.log_artifact(run_id, str(source), 'sdk-interruption')
            target = pathlib.Path(directory) / 'download-interruption'
            target.mkdir()
            downloaded = pathlib.Path(client.download_artifacts(run_id, 'sdk-interruption/' + source.name, str(target)))
            assert hashlib.sha256(downloaded.read_bytes()).digest() == hashlib.sha256(source.read_bytes()).digest()
            print('PASS SDK retry downloaded matching bytes')
            sys.exit(0)
        if recovery:
            try:
                client.log_artifact(run_id, str(source), 'recovery')
            except Exception:
                pass
            else:
                raise AssertionError('lost completion reply must fail the first SDK attempt')
            client.log_artifact(run_id, str(source), 'recovery')
            print('PASS SDK retry created a new reservation')
            sys.exit(0)
        client.log_artifact(run_id, str(source), 'nested')
        target = pathlib.Path(directory) / 'download'
        target.mkdir()
        result = pathlib.Path(client.download_artifacts(run_id, 'nested/sample.txt', str(target)))
        assert result.read_bytes() == source.read_bytes()
        if os.environ.get('P03_LARGE') == '1':
            for size in (0, 128 * 1024 * 1024):
                source = pathlib.Path(directory) / f'p03-{size}.bin'
                chunk = bytes(range(256)) * 4096
                with source.open('wb') as handle:
                    for _ in range(size // len(chunk)):
                        handle.write(chunk)
                client.log_artifact(run_id, str(source), 'p03')
                result = pathlib.Path(client.download_artifacts(run_id, 'p03/' + source.name, str(target)))
                def digest(path):
                    sha = hashlib.sha256()
                    with path.open('rb') as handle:
                        for part in iter(lambda: handle.read(1024 * 1024), b''):
                            sha.update(part)
                    return sha.hexdigest()
                assert digest(source) == digest(result)
                print(f'PASS P03 {size} bytes sha256 {digest(source)}')
    print('PASS SDK run-created artifact URI direct upload and download')
