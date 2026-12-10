# MVP feature cut

| Track | Stage behavior | Verification task and environment |
| --- | --- | --- |
| F-01 Tracking | Qualify advertised tracking, metric history, batches and logged-model/dataset lineage. | M02 · Hosted Gateway and Core, pinned SDK |
| F-01 Registry | Qualify registry operations, versions, aliases, tags and authorized model loads. | M02 · Hosted multi-file version and alias loads |
| F-02 Managed artifacts | Qualify separate buckets, authorized list/download, completion, abort and deletion. | M02 · Hosted buckets and reconcile Workflow |
| F-02 Storage profiles | Separate application, model and artifact stores and caller-resolved external references. | M02/M06 · Three stores and caller-resolved external URIs |
| F-03 UI and search | Supported Registry and Experiments views, run comparison and scoped FTS/tag search. | M02 · Access-authenticated SSR and scoped search |
| F-04 Access and settings | Access, roles, scoped revocable CI credentials and audited admin settings. | M01 · Live Access roles, CI credentials and revocation |
| F-05 Webhooks | Admin configuration, synchronous test, signed and unsigned delivery, DLQ, retry and replay. | M05 · Hosted consumer, DLQ, vault and approved receiver |
| F-05 Exports | Bounded export and authorized download of complete output. Deny incomplete and unauthorized retrieval. | M06 · Hosted Export Workflow, private R2 and authorized streaming |
| F-06 Assistant | Verify disabled mode. When enabled qualify scoped read-only tools, quota and fail-closed admission. | M03 · Disabled always, approved connection when enabled |
| F-07 Operations | Health, readiness, redacted signals and operator runbooks for enabled services. | M04 · Alert routing, redaction and production handoff |

The [canonical matrix](../../FEATURES.md) supplies target and other stage cuts. [Tasks](tasks.md) supply dependencies and evidence.
