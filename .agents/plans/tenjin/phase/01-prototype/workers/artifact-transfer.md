# Prototype · Artifact Transfer Worker

Status: proposed. Private managed transfer Worker with model and experiment R2 bindings.

## Capability

Qualify separate bucket routing and fenced upload recovery through the hosted or explicitly invoked reconciliation path.

## Dependencies and interfaces

T02 Core.ArtifactState, MODEL_WEIGHTS, RUN_ARTIFACTS and RECONCILE_WF isolated fixtures.

## Exit evidence

Use the P03 recipe on isolated bindings. Complete the object in R2, lose the D1 publication and then deliver the SDK abort. Reconcile the original attempt. Record the trigger and object digest alongside Core's terminal catalog state and count of one verified publication. Confirm a live source pin excludes purge. [T04 recovery and routing](../tasks.md#task-t04)

Use the same synthetic HTML report as T03. Verify bucket and URI routing, then inspect the actual download response for attachment disposition. SSR UI records the browser outcome for that report. [T03 browser check](../tasks.md#task-t03)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

At T08, give M02 the report recipe and observed headers, upload fault sequence, redacted receipt, catalog outcome and digest. Record unresolved uploads and clean or quarantine them. Retire the isolated report object, test-only triggers and fixture buckets when the evidence has been preserved and quarantined objects are accounted for. [T08 handoff](../tasks.md#task-t08)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/artifact-transfer.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
