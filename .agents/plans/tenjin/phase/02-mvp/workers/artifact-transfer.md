# MVP · Artifact Transfer Worker

Status: proposed. Private managed transfer Worker with model and experiment R2 bindings.

## Capability

Authorize list, upload, abort, complete and download for both managed buckets; run scheduled reconciliation.

## Dependencies and interfaces

M01 scoped grants, Core.ArtifactState, both R2 buckets and RECONCILE_WF.

## Exit evidence

On hosted bindings, recreate the T03/T04 HTML report. Through the authorized browser transfer path, verify the actual object download carries attachment disposition by default. Retain the report recipe and observed header for comparison with the UI's browser result. [M02 hosted comparisons](../tasks.md#m02-hosted-comparisons)

Repeat T04's R2 completion, lost D1 publication and SDK abort. Let the hosted reconciliation Workflow process the original attempt. Compare the object digest, Core's final catalog state and count of one verified publication with the isolated case. Record the redacted receipt. M02/M07 also require C-03/C-04/C-06 evidence for both buckets, pinned snapshot renewal, denial after revocation and live-source purge protection.

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Before M07, retire staged report objects and replace staging keys and buckets after preserving recipes, receipts and registered generations needed by the pilot. Verify pilot bindings exclude fault controls and test-only reconciliation triggers and retain the scheduled reconciliation Workflow. At M04, give O02 the protected recovery fixtures and O05 the generation and credential-version references needed for lifecycle and rotation. Record what was retired or retained. [M07 admission](../tasks.md#task-m07) · [M04 post-pilot handoff](../tasks.md#task-m04)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/artifact-transfer.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
