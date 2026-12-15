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

Two local runs on 2026-12-15 matched before the raw readback check was added.
A subsequent run recorded the [normalized result](lineage.json), including
the raw API readback. The script exits nonzero when a required relationship fails. The Registry readback omitted
`model_id` even though the client supplied it to create. Inspection of the
pinned `mlflow.store.model_registry.sqlalchemy_store.SqlAlchemyStore.create_model_version`
shows that the SQL model version constructor does not persist the argument.
The expected and observed values remain separate in the fixture. T01 cannot
pass the required Registry-to-logged-model relationship until this discrepancy
is resolved or dispositioned against an appropriate pinned upstream oracle.
The existing candidate comparisons and many route-specific error cases remain
open. Hosted webhooks are not configured or exercised.
