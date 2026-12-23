# T01 local lineage and route preparation

Run `python scripts/t01/matrix.py` to generate the route ledger from the contract.
It lists all 65 selected method/path combinations plus discovery, request and
success fields, retry classes, and applicable P01 error receipts. Entries marked
pending need upstream error captures or candidate comparisons. Listing a route
does not mean it was tested. The three named P01 cases are recorded in
[`../p01/oracle.json`](../p01/oracle.json). The route contract's linked pinned
protocol definitions provide field-level sources.

Install the hash-locked P01 requirements into Python 3.12. Run
`MLFLOW_DISABLE_AGENT_HINT=1 python scripts/t01/oracle.py` twice and compare the
JSON outputs. Each run starts a local MLflow 3.18.0 server and disposable SQLite
database and removes them after the run. Dataset input, run output, source run
and Registry source-run reads are asserted using fresh IDs. The output uses
stable labels so independent allocations can be compared.

The [normalized result](lineage.json) records the pinned upstream response.
The Registry accepts `model_id`, but the SQL version constructor and the
version protobuf conversions omit it from raw and SDK readback. Preserve that
observation as a compatibility constraint. The artifact-location source is
retained as a separate control. The `direct_identity` result distinguishes
`absent`, `partial`, `contradictory` and `matched` readbacks. Only a match on
both readers populates `observed_model`. Run `python scripts/t01/oracle.py --require-model-id`
to check the strict gate. A valid source URI can still pass `model_link_passed`
while that strict gate fails.

For the direct relationship, create a version with the exact source
`models:/<logged-model-id>` and matching `model_id`. Both the raw API and the
SDK must read the exact source back, using the model ID allocated in that run.
The run input and output, model source run and Registry source run must match.
The model's `mlflow.modelVersions` reverse tag is a cross-check. A mismatched
source and ID must return `INVALID_PARAMETER_VALUE` without an additional
version or an association on the wrong model. T02 and M02 should compare the
stable labels against their own allocated IDs, never copy IDs from this oracle.

This resolves the relationship representation for the pinned oracle. It does
not complete the T01 endpoint matrix. Candidate comparisons and route-specific
error cases remain open through T08. Draft PR #19 captures a supplemental
artifact-source and route snapshot independently. Hosted webhooks are not
configured or exercised.

## Local Gateway comparison

With the P01 interpreter in `PYTHON` and the Miniflare entry point in
`MINIFLARE_MODULE`, run `node tests/t01/gateway-matrix.mjs` from the repository
root. The JSON separates authentication challenges from unsupported routes.
An unauthenticated probe must never reach Core. This inventory alone gives
no credit for authorized behavior. The three pinned errors run through real
local Gateway and Core workers with temporary D1. Verify parameter replay,
no duplicate allocation and preservation of the original value. The fixture
applies the transaction and lineage migrations (0004 and 0005). Discovery
without Transfer must fail closed. A well-formed URI for an absent model
must return 404. A conflicting model ID must return 400. Neither request
may allocate a version. The [T02 SDK fixture](../t02/lineage.md) checks
the successful path with a model it creates.
No upstream webhook is registered. No transfer or sender is bound.

The lost-create fixture also checks a direct ID lookup after read permission is
revoked. The revoked and unknown IDs return the same 403 response without the
experiment ID or name. Name lookup returns the same 404 body for revoked and
unknown names. The matrix and forwarding comparison currently classify 59
guarded routes and 7 unsupported routes. They do not establish authorized
behavior for the unsupported routes.

## Local Registry mutations and version search

With the pinned Python interpreter and Miniflare module selected as in
Prototype CI, run `TENJIN_R2_LIVE=0 node tests/t02/registry-routes.mjs`.
The fixture applies migration 0017 to a disposable local database and uses
the MLflow 3.18.0 client over loopback. It covers registered model and
version updates, tag set and removal, model rename, alias removal, deletes
and version search. It verifies pinned file membership, denial after grant
withdrawal and atomic rollback on a failed event projection. There is no
sender. The database and ephemeral credential disappear with the runtime.

Descriptions are supported on update. Prompt metadata and deployment jobs
are excluded. Renames need read and write grants on both names and cannot
reuse a destination with historical version IDs. Version search accepts
exact name or run ID equality, default ordering or `version_number ASC`
or `DESC`, with at most 100 rows per signed page. Unsupported queries fail
closed. The fixture does not establish upstream error parity or hosted D1
qualification.

The local metric-history read uses authorization-bound cursors and returns at
most 1000 samples per page, including requests without `max_results`. The stock
SDK follows the continuation token, but the unbounded raw upstream response is
not yet matched. The cursor signing key must be configured. Missing and denied
runs receive the same 403 response. This local fixture has not qualified hosted
behavior or full metric API parity.

## Local experiment lifecycle

Run `node tests/t02-d1/experiments.mjs` using the pinned interpreter and
Miniflare module above. The fixture applies the ordered prototype migrations
including 0016 to a fresh local D1. It exercises both experiment search methods,
rename, soft deletion, restoration and tag deletion. A stock SDK and a second
read-only identity check the same Gateway and Core. The test verifies that
deletion removes the experiment search projection, prevents new runs and tag
writes, and preserves existing tags on restore. Renaming frees the old name.
The migration sets unknown historical timestamps to zero and requires existing
experiment names to be unique.

Search accepts active, deleted and combined views, exact name or simple tag
equality, and a single sort on name, creation time or last update time. The
default is newest first with experiment ID as a stable tie breaker. Each page
returns up to 50 rows. A private search key signs the cursor for this caller
and query. Each read checks current grants. Unsupported filters and orders
return an error. Pages do not provide snapshot isolation across mutations.

This fixture leaves existing run visibility and restoration to the separate
run lifecycle migration. Full upstream query parity, independent review and
hosted qualification remain open. The local binding is disposed on exit.

## Gateway forwarding and SDK retries

With `PYTHON` set to the pinned interpreter, run `node tests/t01/gateway-matrix.mjs > "$TMPDIR/matrix.json"` in a private scratch environment from the repository root. Run `node tests/t01/dispatch.mjs "$TMPDIR/matrix.json"` to compare every method, path, retry class and forwarding decision. Remove the private output after comparison. A forwarded entry must have guarded admission. The stub checks the forwarded body and header allowlist, interrupts one reply and requires caller-initiated recovery. Its success says nothing about the validity of the token in Core.

Run `"$PYTHON" -B -m unittest discover -s tests/t01` in the MLflow 3.18.0 environment with telemetry disabled. The loopback origin checks identical attempts for six calls under a one-retry budget. HTTP 400 gets one attempt. On 503 the two reads, parameter write and tag write get two attempts. Both creates get one. This does not cover the other routes, default retry schedules or an interruption after a real commit.

The same suite drops the first HTTP reply after a synthetic store accepts
a write. The SDK repeats the identical parameter and tag requests, but
reports an error on both creates without retrying. The store models
idempotence. Use a separate Core transaction check to assess real effects.

The matrix also runs the stock client against a loopback HTTP bridge.
For log-parameter and set-tag it discards the first successful response
after Core commits. Require two byte-identical SDK requests for each route,
a successful second response and exactly one stored value for each key in
local D1. The fixture has no sender, remote store or artifact binding.
