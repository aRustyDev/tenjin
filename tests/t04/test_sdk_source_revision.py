"""Pinned clients must not be credited with honoring unsupported revisions."""
import unittest
from unittest.mock import Mock

import mlflow
from mlflow.exceptions import MlflowException
from mlflow.store.artifact.artifact_repository_registry import _artifact_repository_registry
from mlflow.store.artifact.azure_blob_artifact_repo import AzureBlobArtifactRepository
from mlflow.store.artifact.s3_artifact_repo import S3ArtifactRepository


class SourceRevisionTest(unittest.TestCase):
    def test_s3_and_wasbs_parsers_omit_query_revision(self):
        self.assertEqual(mlflow.__version__, '3.18.0')
        s3 = S3ArtifactRepository.__new__(S3ArtifactRepository)
        self.assertEqual(s3.parse_s3_compliant_uri('s3://bucket/path?versionId=old'), ('bucket', 'path'))
        self.assertEqual(
            AzureBlobArtifactRepository.parse_wasbs_uri('wasbs://container@acct.blob.core.windows.net/path?versionId=old'),
            ('container', 'acct', 'path', 'blob.core.windows.net'),
        )

    def test_s3_download_drops_requested_version(self):
        repo = S3ArtifactRepository.__new__(S3ArtifactRepository)
        repo.artifact_uri = 's3://bucket/path?versionId=old'
        repo._bucket_owner_params = {}
        client = Mock()
        repo._get_s3_client = Mock(return_value=client)
        repo.get_s3_file_upload_extra_args = Mock(return_value={})
        repo._download_file('file', '/tmp/synthetic-output')
        client.download_file.assert_called_once_with('bucket', 'path/file', '/tmp/synthetic-output')

    def test_external_schemes_have_no_builtin_artifact_repository(self):
        registry = _artifact_repository_registry.get_registered_artifact_repositories()
        self.assertEqual(registry['https'].__name__, 'HttpArtifactRepository')
        for scheme, uri in [
            ('hf', 'hf://models/owner/model/revision'),
            ('az', 'az://container/model'),
            ('abfs', 'abfs://container@acct.dfs.core.windows.net/model'),
        ]:
            with self.subTest(scheme=scheme):
                self.assertNotIn(scheme, registry)
                with self.assertRaises(MlflowException):
                    _artifact_repository_registry.get_artifact_repository(uri)


if __name__ == '__main__':
    unittest.main()
