# P07 local artifact transport

The P07 tests use a synthetic bearer, local D1 or SQLite, ephemeral Ed25519 keys and a loopback storage origin. Run `node --test tests/p05/identity.test.mjs tests/p07/artifacts.test.mjs` and `MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js node tests/p07/workerd.mjs`. The latter requires the P01 Python 3.12 environment with the hash-locked MLflow 3.18.0 dependencies and may set `P07_PYTHON` to that environment's interpreter.

The stock SDK uploads, lists and downloads a nested file through the Worker service bindings, with bytes sent directly to the separate fixture origin. A second test checks scoped denial, grant audience, completion replay, abort, expiry, tampering and revocation during upload creation. Generated credentials and object bytes are ephemeral. The test server, database and keys are disposed after the run.

This fixture is not an R2 implementation. R2 signing, bucket credentials, isolated bucket scope and hosted behavior are unqualified. Multipart download discovery remains disabled because the fixture has no range implementation. The catalog chooses the last inserted available generation for a path. P03 locally exercises interrupted parts, lost completion replies and fenced reconciliation using write identity. The fixture does not establish hosted crash-recovery behavior. A revocation during reservation can leave a reserved record for later cleanup. No claim is made that issued URLs can be revoked before their expiry.


## P03 recovery preparation

Run `node --test tests/p05/identity.test.mjs tests/p07/artifacts.test.mjs` for a lost completion reply, SDK abort race, mismatched identity and stale claim. Run `P03_LARGE=1 MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE=16777216 MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js node tests/p07/workerd.mjs` for empty and 128 MiB stock SDK round trips. These tests use the local storage fixture, not hosted R2.

Core persists the storage upload ID before issuing credentials. Completion records its ordered parts and a claim fence, and publishes only after an exact-key inspection finds the matching write identity. A lost reply leaves the generation hidden. Once the claim expires, an operator with upload permission can invoke `TENJIN_CORE_URL=http://127.0.0.1:PORT TENJIN_TOKEN=... python3 scripts/p03/reconcile.py UPLOAD_ID` against a trusted local listener to Core. Gateway does not expose this endpoint. A missing or mismatched object remains uncertain. This local command requires an existing Core listener or private service-binding bridge.

For databases created with the original P07 schema, apply `workers/core/migrations/0002_artifact_recovery.sql` once, then `workers/core/migrations/0003_upload_expiry.sql`. A database with the recovery columns already present needs only 0003. Fresh local databases use `artifacts.sql` directly with neither migration. The expiry migration leaves existing deadlines null. Quarantine or retire older incomplete records without known deadlines or storage identities before switching storage implementations.

## Expired multipart uploads

Core sets `upload_expires_at` to one hour after storage admission for this PoC. This deadline determines when cleanup may compete for the upload. It is separate from the part URL lifetime and the 30-second claim lease. Only a private Core binding exposes `POST /internal/artifacts/expire/{experimentId}`. Use a trusted local Core listener with `TENJIN_CORE_URL` and an unexpired scoped `TENJIN_TOKEN` in the environment, then run `python3 scripts/p03/reconcile.py --expire EXPERIMENT_ID`. The caller must have current upload access for that experiment.

Each invocation selects at most eight expired uploading receipts, oldest first, and returns `selected` and `aborted` counts. Repeat for further batches. A competing completion, changed deadline or intervening claim can reduce the aborted count. Core rechecks eligibility at the claim, signs an abort for the exact provider upload and immutable key, and settles only on an affirmative reply with current authority and fence. It never deletes an object. A lost or uncertain reply returns 503 and can leave an `aborting` record. Stop and inspect the ledger and provider evidence before disposition. A subsequent empty sweep cannot prove that a held upload is gone.

Run `node --test tests/p07/expiry.test.mjs` for migration, scope, contention and failure cases. The [joined local S3 witness](../p07-r2/README.md) moves the test receipt's deadline into the past, confirms the partial generation stays hidden, invokes cleanup and replays it. It disposes local storage and D1 after checking object inventory. The PoC uses explicit invocation. Hosted scheduling, live R2 and independent multipart inventory remain unqualified.
