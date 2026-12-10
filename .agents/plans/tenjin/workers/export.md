# Export Worker

**Exposure** · Private authorized download entrypoint and scheduled Workflow.

Own the application exports R2 binding and the Export Workflow. Claim Core-managed jobs, start stable Workflow instances, read authorized bounded pages through Core.ExportRead and write retry-safe chunks and a verified manifest. Record state and outcome through Core.ExportState. Reauthorize the download and stream only completed exports.

Export pages can contain sensitive metadata or PII. Keep only identifiers, cursors and object references in durable Workflow history. The initial export is a bounded logical export with possible concurrent changes across pages. Point-in-time backup and restore require a separate recovery procedure.

Healthy when the scheduler and workflow progress signals respond. Ready when Core and the exports bucket are available. Preserve partial results as unavailable and record terminal failures.

Core.Browser accepts an admin export request and exposes job status. Export Cron deduplicates scheduled jobs by schedule occurrence through Core.ExportState. Persist a bounded keyset cursor and stable field projection, then write immutable chunks with verified digests. The ordered manifest identifies the schema, bounds and every chunk. If R2 has the verified manifest but Core did not mark the job ready, verify it again and finish the same job.

Require current authority over the entire manifest for each download. Export owns cleanup of expired and partial output under the approved retention policy. Monitor stalled jobs, manifest mismatches and cleanup age independently of download latency.

[Interface catalog](../worker-seams/contracts.md) · [State transitions](../worker-seams/recovery.md) · [Operating signals and gates](../worker-seams/operations.md)

[Flow F09](../worker-seams/flows.md) · [Binding inventory](../worker-seams/architecture.md)

## Further seam candidate

Separate Export Download from generation only when measured download traffic or a distinct read-only custodian justifies it. The download service must reauthorize the requesting principal and expose only a verified completed manifest and its authorized objects. Define access to export state, bucket credentials, revocation, manifest visibility, retry and cleanup before introducing the boundary. [Further seam criteria](../PLAN.md#further-seam-decisions)

## Phase specifications

[PoC](../phase/00-poc/workers/export.md) · [Prototype](../phase/01-prototype/workers/export.md) · [MVP](../phase/02-mvp/workers/export.md) · [Production](../phase/03-production/workers/export.md)
