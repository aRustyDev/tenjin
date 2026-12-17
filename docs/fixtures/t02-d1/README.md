# T02 isolated D1 preparation

The private configuration generator now emits `caller.json`, a local Wrangler
entrypoint with a remote service binding to the dedicated Gateway. It accepts
only loopback-hosted MLflow API requests and must be bound to a loopback
interface. It contains no credential and must never be deployed. The caller
configuration and request filter have local unit coverage. The remote service
binding, application credential lifecycle through the deployed Gateway,
provisioning, observation readback, and teardown have not been rehearsed
end-to-end. Do not treat this configuration as an authorization to run them.

This preparation provides a dedicated database definition and an **offline** migration rehearsal. It has not provisioned or accessed a hosted database. `preflight.py` uses in-memory SQLite, not D1, and its passes do not establish hosted D1 behavior. The lineage branch supplies `0005_lineage.sql` separately.

Run from the repository root:

```sh
python3 -B -m unittest discover -s tests/t02-d1 -v
python3 -B scripts/t02-d1/preflight.py
python3 -B scripts/t02-d1/preflight.py --lineage
cd infra/t02-d1
tofu init -backend=false
tofu validate
tofu fmt -check
```

The last preflight requires the lineage migration and fails closed while it is absent. The fresh-schema manifest intentionally does not apply `0002` or `0003`: the current artifact schema already includes those columns and index. These scripts do not accept tokens or connect to Cloudflare. All data is synthetic and in memory.

Before a hosted run, identify the account, unique `tenjin-t02-qual-*` name and database ID, exact candidate commit and migration hashes. Independently inspect the account inventory to ensure the chosen name and ID identify the dedicated database. Record a bounded time window, cleanup owner and spend budget after checking the current account plan and usage. Cloudflare charges depend on D1 rows read, rows written, storage and the number of databases. Local remote bindings can also consume remote service usage. See [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

Use a dedicated, short-lived Cloudflare token limited to the target account with D1 Edit for creation, schema, reads, writes and deletion. Provisioning and operating remote Workers bindings may require additional Workers permissions. Verify the effective grant against the selected runner and account before use. Keep tokens in an approved secret store, never configuration, plans, evidence or source control. A separately scoped verifier needs D1 Read to inspect database existence. Record credential references and expiration, without values. The OpenTofu S3 backend must be separately provisioned with encryption, restricted access, locking and a distinct state key. Do not commit backend credentials, state, plan files or tfvars.

`runner.py` prepares local Wrangler configurations from a nonsecret target JSON and a D1 info response. It checks the name and UUID and emits only a D1 binding and an internal Gateway-to-Core binding. It does not contact Cloudflare or start a Worker. Obtain the JSON with `wrangler d1 info <name> --json`, using the approved account context, and save the output privately. The info response does not attest the account, so separately verify the account context and inventory. The configuration is a JSON object with `account_id`, `database_name`, `database_id`, `webhooks_enabled` and `r2_enabled`, with the last two set to false. Then run:

```sh
python3 -B scripts/t02-d1/runner.py --config /private/path/target.json --d1-info /private/path/d1-info.json --output-directory /private/path/new-runner-directory
wrangler dev --config /private/path/new-runner-directory/gateway.json --config /private/path/new-runner-directory/core.json
```

The second command starts a local Worker session with a remote D1 binding and may create a remote proxy and incur charges. It must only be run during the approved qualification. It has not been executed for this preparation. For offline testing set the generated D1 binding's `remote` field to false. Wrangler displayed it as remote even with `--local` while `remote` was true. The D1 info receipt is an input, not authenticated proof, so verify its source and age before use.

`hosted.py` also prepares explicit `identity`, `bootstrap`, and `witness` subcommands. They have only been tested against a local fake, and each requires the target JSON and `CLOUDFLARE_API_TOKEN` in the process environment. `identity` reads the database from the account-scoped API and compares its name and UUID. `bootstrap` verifies identity and emptiness, then applies the manifest one statement at a time. `witness` verifies the same identity and exercises a synthetic Registry write, its index, audit and event projections, and an injected rollback. The witness accesses the D1 API directly and does not demonstrate the Worker binding. It leaves synthetic rows to be removed when the dedicated database is destroyed. If bootstrapping fails after any statement, treat the database as partially initialized and destroy it rather than retrying. If injected trigger cleanup fails, preserve the failure and dispose of the database. Never use these subcommands against an existing database.

`fixture_credentials.py` prepares a random short-lived synthetic application token, its digest and parameterized SQL for a fixture creator and one model's read/write permissions. It executes no SQL and never writes the token to disk. Its SQLite tests execute the statements in one local transaction and verify scope, expiry and denial of invalid lifetimes. Connecting it to a hosted bootstrap, guaranteeing atomic installation, managing token custody and revocation remain open.

Execution of the full transaction and SDK lineage witness through the generated Worker binding and end-to-end teardown remain open. The direct API witness does not test version races, lost responses or webhook delivery. The existing `tests/t02/workerd.mjs` contains useful assertions and an injected fault Worker but directly owns a Miniflare-local D1 database and synthetic service binding. It cannot target the generated Wrangler remote binding unchanged. Extract its assertions and fault proxy into a runner that can use the isolated remote target, and verify that runner independently before claiming hosted coverage.

Compare the OpenTofu plan and provider account against the approved inventory. Apply only after scope, grants and budget are confirmed. Apply the manifest in order to a fresh database, then run the same source, index, audit and outbox atomicity, concurrency, failure and SDK lineage cases through the actual Worker binding. Record hashes, candidate, environment and redacted counts. Handle an interrupted write as ambiguous until readback establishes the committed state.

At teardown stop the local runner, revoke fixture identities and the temporary Cloudflare token, destroy the dedicated database with the reviewed OpenTofu state, and independently confirm its ID is absent and the credentials no longer work. Confirm no Worker, Queue, webhook receiver, delivery destination or R2 binding was deployed. Retain redacted receipts under the agreed evidence custody policy and remove temporary local configuration and any transient state copies. If the database cannot be destroyed, report the remaining resource and owner and retry without widening scope.

## Local SDK and search scope rehearsal

With the pinned MLflow interpreter in `PYTHON` and the same Miniflare module used by the T02 workerd tests, run `node tests/t02-d1/scoped-search.mjs` from the repository root. It uses the [shared binding](binding-witness.md) in hard-coded local mode and the [fixture credential lifecycle](credentials.md). The disposable Gateway, Core and D1 have no Transfer or delivery binding. A synthetic credential reaches the SDK over stdin. Never supply a remote URL or real token.

The grant batch must roll back on failure. A different name is denied. An event insertion fault must leave source, search projection, audit, event and delivery counts at zero. The fixture then adds synthetic subscription revisions without destinations. A fault after delivery insertion must again leave all five counts at zero. Recovery creates one model and one pending row for the latest eligible revision. Disabling that subscription and retrying the create must preserve the original revision and return the duplicate error. The binding has no dispatcher. Nothing is sent. Revocation must block the next write. Disposal runs on every exit. Hosted qualification still needs independent binding and grant inspection, isolated migration and cleanup evidence, a remote SDK run and a delivery-off check.

The private FTS query joins the fixture’s read grant and live credential. It must return one matching row with the read grant, zero after removing just that grant and zero after verified revocation. The projection remains intact. The public Registry search endpoint must continue returning 404 in both cases. Public search remains an open feature.
