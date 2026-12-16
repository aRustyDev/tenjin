# T02 fixture credential lifecycle

`scripts/t02-d1/credentials.mjs` operates on an existing D1 binding. It does not contact Cloudflare, provision a database, or configure delivery. Use it only with an isolated qualification database.

Generate a fixture with `prepareFixture()` and keep its bearer token in process memory. Before installation, write `recoveryHandle(fixture)` to an access-restricted run journal. The handle contains a digest, credential ID and expiry but no bearer token. Treat the digest as sensitive verifier material and do not put it in logs or evidence. Retain the journal through teardown and securely remove it afterward.

`install(db, fixture)` atomically installs a short-lived credential, creator authority, and read/write grants for one model. The default lifetime is five minutes and the maximum is fifteen. Immediately create the uniquely named experiment through Gateway and call `scopeExperiment(db, fixture, experimentId)`. It removes creator authority and checks the complete effective grants and experiment ownership. Stop and revoke if verification fails. The creator grant permits arbitrary experiment creation until removed, so run the fixture against an isolated Gateway without concurrent users.

If the create response is lost, inspect `experiment_creation` for the fixture credential and exact experiment name before deciding what happened. Do not blindly repeat the create. If exactly one matching experiment exists, narrow its scope. Otherwise revoke and investigate. Both installation and revocation reconcile a lost write response by inspecting current state. If inspection fails or disagrees, preserve the recovery handle and treat the state as unresolved.

`revoke(db, fixtureOrRecoveryHandle)` marks the credential revoked and removes all its creator, experiment and model grants in a single batch. It is repeatable and verifies identity and revoked state. `verifyRevoked` confirms the credential and grants. Test Gateway denial separately. If the process ends unexpectedly, reload the recovery handle to revoke without recovering the bearer token. Destruction of the dedicated database is a separate teardown step.

Local test, with Node and Miniflare available:

```sh
MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js node tests/t02-d1/credentials.mjs
```

This test runs the actual Gateway and Core against disposable local D1. It establishes no hosted D1 or observability evidence. No Queue, R2 or webhook service is configured.
