# T02 local SDK lineage

The local witness exercises the stock MLflow 3.18.0 SDK through Gateway and Core against disposable D1. Apply `workers/core/migrations/0005_lineage.sql` after `0004_local_transactions.sql`. The witness seeds a synthetic available artifact catalog entry so Registry source pinning remains active. The seed has no associated remote object and is not artifact transfer evidence.

```sh
PYTHON=/path/to/p01-venv/bin/python MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js node tests/t02/lineage.mjs
```

The SDK reads the dataset input, run output, logged-model source run, direct `models:/<logged-model-id>` Registry source, artifact source control and reverse Registry association. Comparisons use locally allocated IDs and the pinned T01 labels. The harness checks mismatch rejection, input identity and retry, whole-batch validation, atomic output batch failure, expiry and revocation, including revocation between logged-model reads. The local workers, database and synthetic credential are disposed at exit. No R2, Queue or delivery worker is configured.

This is a limited implementation of the fixture path, not complete MLflow logged-model or dataset support. It does not qualify hosted D1, all route errors, scoped search or the full T01 matrix. Those remain open along with independent review.
