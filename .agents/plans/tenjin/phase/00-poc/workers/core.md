# PoC · Metadata Core Worker

Status: proposed. Private D1 authority and outbox owner.

## Capability

Persist experiment, run and registry metadata, authorize scoped client and own upload reservation and version snapshot.

## Dependencies and interfaces

P01/P05, isolated D1 META_DB, Gateway Core.SDK and Transfer Core.ArtifactState.

## Exit evidence

Read back the committed run in isolated D1. Verify that registration links its published source to a version that pins each file generation. After an alias move, a load already in progress must still resolve those generations. Denial must leave state unchanged. [P02 tracking](../tasks.md#task-p02) · [P06 source and version](../tasks.md#task-p06)

For the interrupted P03 upload, inspect the original reservation and distinguish it from any reservation created by the SDK retry. Verify incomplete files stay hidden from list and download. Record the reconciliation trigger, guarded transition and final catalog state against the original receipt. Publish only on verified completion. [P03 recovery](../tasks.md#task-p03)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

At P04, retain the sanitized catalog observations, receipts and source digests for T01/T04. Reconcile outstanding uploads or explicitly retain their evidence and resources for review. Record exceptions before retiring the isolated database and credentials. [P04 handoff](../tasks.md#task-p04)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/core.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
