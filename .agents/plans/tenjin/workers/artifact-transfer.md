# Artifact Transfer Worker

**Exposure** · Private named service entrypoints and scheduled reconciliation.

Own model-weights and experiment-artifacts R2 bindings and bucket-scoped signing credentials. Authorize every create, complete, abort, list and download against the requested resource through Core.ArtifactState. Generate short-lived URLs for exact object generations and multipart parts. The SDK transfers bytes directly to R2. External S3, Azure Blob and Hugging Face references remain caller-resolved.

Reserve a logical path and generation in Core, create multipart state, record the upload ID, and issue part URLs. Claim completion in Core before completing R2 and verifying available object evidence. Publish the generation only after completion. Keep durable intent for reconciliation when R2 completion and D1 publication diverge. Normalize paths, suppress URLs and credentials in logs, and protect referenced generations from purge.

Cron starts the Artifact Reconcile Workflow using the host Worker's bindings. It claims eligible records, recovers verified completions, aborts expired multipart uploads or purges only after Core confirms eligibility. R2 lifecycle rules transition eligible objects to Infrequent Access. Hosted tests must qualify empty files, interrupted transfers and stock SDK multipart behavior.

Healthy when request handling and scheduled progress respond. Ready for each transfer when Core, the relevant bucket and signing credentials are usable. Reconciliation pauses and preserves uncertain state when dependencies fail.

A versioned managed-model root names an immutable directory snapshot. List entries, issue signed GETs and renew expired URLs against that same snapshot after checking current scope. New alias resolutions may identify a different version. Apply the upload state table to each immutable physical generation. If R2 completion succeeds and Core publication times out, retain the object even when the SDK then requests abort. Reconciliation publishes only on matching completion intent and object evidence. Monitor overdue claims and unresolved evidence separately from interactive transfer failures.

[Interface catalog](../worker-seams/contracts.md) · [State transitions](../worker-seams/recovery.md) · [Operating signals and gates](../worker-seams/operations.md)

[Flows F04–F06](../worker-seams/flows.md) · [Binding inventory](../worker-seams/architecture.md)

## Further seam candidates

Separate Model Transfer and Experiment Artifact Transfer only when bucket custodians, credential policies or measured traffic justify it. Each candidate Worker must bind and sign for only its authorized bucket, with platform-enforced credential scopes. Core remains the authority for upload reservations, immutable generations, references, completion and purge claims.

A separate Artifact Reconciler is conditional on independent operational ownership or enforceable separation of maintenance credentials. It must use Core claims and exact generation IDs, exclude active uploads and referenced objects, and preserve uncertain states for recovery. Test completion-versus-abort, registration-versus-purge and retry races before adopting either split. [Candidate flow and data](../worker-seams/further-seams.md#candidate-2--split-managed-transfer-by-bucket) · [Decision criteria](../PLAN.md#further-seam-decisions)

## Phase specifications

[PoC](../phase/00-poc/workers/artifact-transfer.md) · [Prototype](../phase/01-prototype/workers/artifact-transfer.md) · [MVP](../phase/02-mvp/workers/artifact-transfer.md) · [Production](../phase/03-production/workers/artifact-transfer.md)
