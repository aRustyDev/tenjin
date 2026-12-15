# P06 local managed Registry proof

This fixture exercises the [PoC model-load case](../../../.agents/plans/tenjin/phase/00-poc/plan.md) with the [P01](../p01/README.md) Python 3.12 environment, stock MLflow 3.18.0, Miniflare, local D1 and the [P07](../p07/README.md) loopback byte origin. It uses a synthetic identity and fresh signing keys. It has no hosted webhook or live R2 bindings.

## Run from the repository root

```sh
TENJIN_R2_LIVE=0 \
PYTHON=/path/to/p01-venv/bin/python \
MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js \
node tests/integration/workerd.mjs --p06
```

The harness creates a disposable database from `schema.sql`, `artifacts.sql`, `tracking.sql` and [registry.sql](../../../workers/core/registry.sql) in Core. It first checks the run's managed artifact URI and a baseline round trip. It grants one synthetic credential experiment creation, run access and upload rights, plus `read` and `write` on the exact model `tenjin-p06`. Model grants confer no experiment rights. No global grants, cloud accounts or stored secrets are required.

## What must pass

1. Log a two-file pyfunc model to the run. Create the registered model and version 1 from `runs:/<run>/model`. Load and predict using both `models:/tenjin-p06/1` and `models:/tenjin-p06@champion`. The loader module is a trusted local test dependency.
2. Resolve the alias once and download the manifest. Hold the issued weights URL. Replace the weights under the same run path, add a file, register version 2 using the run's `mlflow-artifacts:` URI and move the alias.
3. Advance only the loopback origin's clock. Require 403 for the old URL and explicitly request another through the same resolved SDK repository. The renewed read, listing and all SHA-256 digests must match version 1. A fresh alias load must see version 2 and predict with the new weights. This uses the pinned SDK's URL helper to drive expiry and makes no claim about automatic client retries.
4. Reject external sources, mismatched runs or experiments, path traversal, unpublished directories, file/directory collisions, missing targets and writes under a version root. Check that failed registration leaves no allocated version or file pins. A pinned upload must resist deletion. Withdrawing model or source access must prevent fresh reads and renewal. A previously signed URL remains valid until expiry.

## Check the interaction with upload expiry

When the Core upload-expiry migration and private sweep are present, replace `--p06` with `--p06-with-expiry`. This combined test starts a third upload to the same weights path and leaves it incomplete. It backdates all three deadlines in disposable D1, verifies both registered versions, runs the sweep twice and verifies both versions again. Exactly the incomplete replacement must be aborted. Replay must select zero uploads. The terminal receipt remains until fixture disposal.

## R2-backed witness

The joined [R2 harness](../p07-r2/README.md) accepts `--p06`. Set `TENJIN_R2_LIVE=0` to run it with local R2 simulation. Use the same Python, Miniflare and adapter bundle inputs as the joined harness. The P06 option uses a ten-second signed URL lifetime and waits for real expiry, then verifies renewal against the original version. It also exercises the abandoned replacement sweep and scope revocation. Each returned signed URL must match the configured endpoint, bucket and generation path before it reaches the SDK. The local tracking and registry endpoints remain on loopback. The fixture disables Requests redirects for SDK operations, and explicit fetches reject redirects. This is a test transport policy and does not modify the SDK installation.

Live R2 use is separately gated by the existing preflight and requires the protected journal and an isolated bucket. The harness records each new upload intent and uses the same identity-checked deletion and inventory process for P06 uploads. Failed and uncertain operations are retained for reconciliation. The simulator cannot independently enumerate multipart uploads. Never publish the journal, credentials or signed URLs. Hosted webhooks are not configured by this fixture.

## Boundaries and cleanup

Core supports model create/get, version create/get, get-download-uri and alias set/get. Each version records the latest available upload ID for each relative path in a single D1 statement. Authorization is checked against the named model and source experiment. Lists and downloads use the numeric version root and pinned IDs. The source must be a managed run directory with unambiguous ASCII paths. Tags, arbitrary external URIs, deletion, search and hosted operation are outside this fixture.

Start each run with fresh in-memory state. Keep the test's files and signed URLs on loopback. The SDK removes temporary model directories on exit. The test checks for no active multipart uploads, revokes its fixture identity and verifies denial. The harness disposes the Workers, database and byte origin in `finally`, including after failure. If interrupted, discard the entire local fixture and rerun from scratch. No shared schema rollback is needed.

This is local preparation. Isolated P07/P03 storage qualification and a repeat against that qualified storage remain open before P06 acceptance and P04 evidence handoff.
