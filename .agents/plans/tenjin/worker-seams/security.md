# Security and qualification

[Companion index](index.md) · [Architecture](architecture.md) · [Flows and data](flows.md)

## 4. Security boundaries and acceptance gates

| Data class | Scope and placement | Lifetime and access |
|---|---|---|
| **Identity and grants** | User keyed by issuer and subject. CI keyed by org, client, allowed actions, and resource scope. D1 holds mappings, grant state, and credential digests. | Assertions, raw bearers, and delegated grants are transient. Revocation applies to new admissions. Minimize profile PII, and use opaque actor IDs in audit. |
| **Tracking and Registry metadata** | Org plus experiment, run, logged model, or registered model/version. D1 owns the source and FTS index. | Durable. Names, free text, tags, URIs, and signatures can identify users or reveal internal systems. Viewer reads, engineer writes within scope, and explicit CI grants. |
| **Artifact and export bytes** | Separate private R2 buckets, scoped by resource and immutable generation or export job. | Durable until retention or approved deletion. Model weights, datasets, HTML, and combined exports are sensitive. Signed URLs expire and are never logged. Issuance, completion, purge, and export reads execute in private Workers. |
| **Secrets and connection material** | R2 signing keys in Artifact Transfer. LLM credentials in Assistant. Encrypted webhook values in a webhook-scoped DO, with its wrapping key in Webhook Delivery. | Durable secret storage with rotation. Plaintext is used only for the authorized operation. D1 holds references. Limit who can change Worker deployments or add bindings. |
| **Async state and observability** | D1 stores operation state. Queue and Workflow pass org-scoped IDs, versions, and cursors. | Keep job history and redacted audit for the operational retention window. Exclude credentials, signed URLs, artifact bytes, search strings, and prompt content from queue payloads, checkpoints, and telemetry. |

Qualify the proposed split with these checks:

- **SDK and transaction checks.** Use stock `mlflow==3.18.0` to create and restore experiments and runs, retry log batches, finalize logged models, allocate concurrent Registry versions, switch aliases, and load models by version and alias. Verify model and run artifact URI paths, empty and large file transfers, expired URLs, and the synchronous webhook test. Check search results and tag suggestions immediately after writes.
- **Privilege checks.** Verify every private Worker is unreachable through public and version URLs. Test cross-resource requests, forged actor headers, revoked CI tokens, grants with the wrong service audience, unauthorized FTS results, blocked webhook destinations, and absence of credentials and content in durable logs.
- **Recovery checks.** Interrupt upload creation, R2 completion, catalog publication, Queue publication, the webhook send-to-ledger transition, and export chunk writes. Verify reconciliation converges, duplicate delivery cannot corrupt internal state, and purge cannot remove a referenced generation.
- **Capacity and rollout.** Measure D1 metric ingestion, D1 growth, SSR search latency, signing and transfer time, oldest unpublished delivery, DLQ count, and stalled Workflow jobs under representative load. Introduce named entrypoints and versioned contracts first. Move artifact transfer and webhook egress next, then export, and enable Assistant after its quota and data-sharing checks pass. Keep old consumers and compatible schemas available while outstanding operations drain.

Hosted SDK, load, and fault-injection checks remain acceptance gates. [Existing seam bundle](../seams/index.md)

Trace private callers and grant verification through the [interface catalog](contracts.md). Run the [fault scenarios](operations.md#fault-scenarios-for-the-acceptance-record) and [restore sequence](recovery.md#restore-and-reopen--c-10) on a named candidate. Record disabled-mode evidence for every pilot and provider evidence for enabled candidates.

<!-- OBS-v1 -->
## Worker observability acceptance

Inventory the deployer, scoped observer, independent reviewer and sink custodian. Test intended query access and foreign denial, record sampling and retention, then restore grants and verify disposal. See [Tenjin OBS-v1](../observability.md#task-observe).
