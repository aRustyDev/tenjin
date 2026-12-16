# PoC plan

Prove the first production dependency end to end. Using stock `mlflow==3.18.0`, a scoped client can log a run, register managed model files and retrieve the same bytes by version or alias. Use an isolated Gateway, Metadata Core, Artifact Transfer, D1 and R2. The SSR UI can use a local fixture. Capture webhook wire examples for Prototype. Export and Assistant execution begin in later stages.

| Prerequisite | Required contract | Verification and expected result |
| --- | --- | --- |
| P01 → P05 | F00–F02 · Gateway authenticates through Core.SDK. Core alone commits tracking metadata. | Capture the pinned request, response and error for the selected SDK calls. A permitted identity creates an experiment and run and logs sample params, metrics and tags (P02, C-01). A denied identity produces no write or transfer grant. |
| P05 → P07 → P03 | F04 and the upload portion of F06 · Gateway advertises presigned-only transfer and calls Artifacts.SDKTransfer. Core.ArtifactState owns the reservation. The SDK sends bytes directly to R2. | Read the discovery flags. Round-trip an empty file and a file above 100 MB and below 500 MiB, comparing digests. Interrupt a transfer, retry with the stock SDK and inspect the original upload ID, catalog state and R2 evidence. An incomplete generation stays hidden. Reconcile that upload ID. Abort an expired incomplete upload, publish only a proven completion, and retain uncertain evidence for review (C-04). |
| P02 and P03 → P06 | F03/F05 · A managed Registry version pins a directory and its file generations. A new GET or URL renewal checks current access. | Load by numeric version and alias. During a multi-file alias load, move the alias and replace a logical file. Expire a URL and request a fresh one. Compare the listing and all file digests with the original snapshot. A fresh alias load sees the new target (C-03/C-04). |

**Handoff to Prototype.** P04 collects the scoped C-01, C-03 and C-04 evidence before retiring temporary buckets, test credentials and fixtures. Include the SDK-visible failure, upload receipt, object and catalog observations, and fixture provenance. T01 uses these cases to expand the route matrix. T04 uses the original upload evidence to qualify automated reconciliation and purge fencing.

[Stage invariants](spec.md) · [Feature cut](features.md) · [Tasks](tasks.md) · [Evidence record](../../ROADMAP.md#qualification-evidence) · [Source interface catalog](../../worker-seams/contracts.md)

## Handoff and temporary resources

P04 records the named candidate, stock SDK version, sanitized oracle, fixture provenance, SDK-visible errors, receipts, object/catalog state and pinned file digests. Pass reusable fixtures and reproduction instructions to T01 and upload evidence to T04. Reconcile or explicitly retain uncertain uploads, revoke isolated credentials and retire the isolated D1/R2 resources and local UI fixture after documenting cleanup and required evidence retention. The stage owner records any exceptions before handoff. [Handoff register](../../ROADMAP.md#development-handoffs-and-temporary-work)

<!-- OBS-v1 -->
## Worker observability acceptance

Keep optional application telemetry off by default. Operational health remains mandatory. Distinguish MLflow experiment metrics from service metrics. P04 reviews scoped receipts. At T02 compare atomic metadata, FTS and outbox commits on retry. T08 joins the selected Prototype paths. Keep T05 and M05 separately gated for the chosen transport, with isolated receivers and no implicit webhook enablement. Preserve T08 → M01 and M07 admission dependencies. See [Tenjin OBS-v1](../../observability.md#task-observe).
