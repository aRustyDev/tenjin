# P07 local artifact transport

The P07 tests use a synthetic bearer, local D1 or SQLite, ephemeral Ed25519 keys and a loopback storage origin. Run `node --test tests/p05/identity.test.mjs tests/p07/artifacts.test.mjs` and `MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js node tests/p07/workerd.mjs`. The latter requires the P01 Python 3.12 environment with the hash-locked MLflow 3.18.0 dependencies and may set `P07_PYTHON` to that environment's interpreter.

The stock SDK uploads, lists and downloads a nested file through the Worker service bindings, with bytes sent directly to the separate fixture origin. A second test checks scoped denial, grant audience, completion replay, abort, expiry, tampering and revocation during upload creation. Generated credentials and object bytes are ephemeral. The test server, database and keys are disposed after the run.

This fixture is not an R2 implementation. R2 signing, bucket credentials, isolated bucket scope and hosted behavior are unqualified. Multipart download discovery remains disabled because the fixture has no range implementation. The catalog chooses the last inserted available generation for a path. P03 locally exercises interrupted parts, lost completion replies and fenced reconciliation using write identity. The fixture does not establish hosted crash-recovery behavior. A revocation during reservation can leave a reserved record for later cleanup. No claim is made that issued URLs can be revoked before their expiry.


## P03 recovery preparation

Run `node --test tests/p05/identity.test.mjs tests/p07/artifacts.test.mjs` for a lost completion reply, SDK abort race, mismatched identity and stale claim. Run `P03_LARGE=1 MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE=16777216 MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js node tests/p07/workerd.mjs` for empty and 128 MiB stock SDK round trips. These tests use the local storage fixture, not hosted R2.

Core persists the storage upload ID before issuing credentials. Completion records its ordered parts and a claim fence, and publishes only after an exact-key inspection finds the matching write identity. A lost reply leaves the generation hidden. Once the claim expires, an operator with upload permission can invoke `TENJIN_CORE_URL=http://127.0.0.1:PORT TENJIN_TOKEN=... python3 scripts/p03/reconcile.py UPLOAD_ID` against a trusted local listener to Core. Gateway does not expose this endpoint. A missing or mismatched object remains uncertain. This local command requires an existing Core listener or private service-binding bridge.

For databases created with the earlier P07 schema, apply `workers/core/migrations/0002_artifact_recovery.sql` once before serving this version. Previously reserved and uploading local-fixture records have no R2 provider upload ID and cannot resume as R2 uploads. Quarantine or retire those records before switching storage implementations. Fresh local databases use `artifacts.sql` directly and must not also apply this migration.

Expired or uncertain incomplete uploads still require operator disposition or bucket lifecycle cleanup. A timed-out storage write may complete after its claim expires. Immutable object keys and write identity preserve its evidence, while the claim fence prevents stale catalog publication. R2 and combined P03 qualification remain open until the isolated live proof passes.
