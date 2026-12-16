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
retained as a separate control.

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
