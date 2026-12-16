# T02 D1 binding witness

This witness exercises Gateway and Core through a disposable local D1 or an explicitly selected remote D1 binding. It requires the `credentials.mjs` lifecycle from the companion fixture credential branch. It has no R2, Queue, sender, or webhook receiver. It refuses a remote target if delivery or R2 is enabled, verifies the account-scoped database identity, and refuses an unavailable remote proxy. Both the identity query and proxy use the same Cloudflare credential. The remote database must already have the full migration manifest applied to an otherwise empty dedicated fixture.

For local use, install the project's compatible Miniflare and MLflow 3.18.0, then run:

```sh
MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js PYTHON=/path/to/python node scripts/t02-d1/witness.mjs
```

Remote mode requires `TENJIN_D1_MODE=remote`, a target JSON path in `TENJIN_D1_TARGET`, the generated core config path in `TENJIN_D1_CONFIG`, a Cloudflare API token in `CLOUDFLARE_API_TOKEN`, and a new absolute journal path outside the checkout in `TENJIN_D1_JOURNAL`. Use `WRANGLER_MODULE` if Wrangler is not resolvable from this checkout. The private journal records the credential recovery handle before installation and its verified revocation after completion. It never contains the bearer token. Retain the journal on failure and reconcile the identity and its grants before destroying the dedicated database. Dispose the database and verify absence separately. Remote bindings may incur usage and can write real data.

The witness checks local or remote Gateway-to-Core behavior, scoped model access, concurrent numeric versions, one committed SDK response loss with one counted attempt, alias reassignment and rollback, immutable parameters, metric retry deduplication, stock SDK dataset/run/logged-model lineage and raw Registry source relationships. It adds destination-free synthetic subscription revisions to test late delivery insertion rollback, recovery to one unsent pending row and revision pinning after disable and retry. It then deletes the synthetic delivery and subscription rows before other writes. No dispatcher is connected. Scoped search must hide the model after withdrawal of its read grant. Credential revocation is verified before reporting cleanup. A bounded live run of candidate `5e388b87ac457329504e64d52e8f57757dd39fd3` passed on December 16, 2026, using local Gateway and Core Workers with a remote D1 binding. The isolated database, Worker and credentials were independently verified retired. Deployed Worker observability and hosted webhook qualification remain open.

The lost-create scenario now sets a one-retry SDK budget and zero backoff. A local D1 rerun still observed one create attempt and one allocated version after the committed response was lost. The earlier remote witness used zero retries, so the retry-enabled result is local evidence only.

The historical witness manifest remains unchanged. For local prototype integration, `scripts/t02-d1/prototype-manifest.json` lists migrations applied after the historical lineage manifest. `node tests/t02-d1/prototype-migrations.mjs` exercises that order on both fresh and populated local D1 fixtures. This manifest is a local test input and does not by itself configure a hosted bootstrap.

If a fault trigger or counter creation times out, its commit status is ambiguous. Inspect the dedicated database for `t02_witness_fail` and `t02_fault_attempts`. A surviving object leaves fault-fixture cleanup unresolved. Dispose of the dedicated database and verify its absence before closing teardown. A credential-revoked journal entry confirms only credential revocation.
