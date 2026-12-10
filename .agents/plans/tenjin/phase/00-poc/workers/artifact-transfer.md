# PoC · Artifact Transfer Worker

Status: proposed. Private managed transfer Worker with one isolated managed-model R2 bucket.

## Capability

Create authorized direct multipart reservations and issue exact-generation URLs for isolated R2.

## Dependencies and interfaces

P01/P05, Core.ArtifactState and isolated model bucket credentials, SDK direct R2 path.

## Exit evidence

With the stock SDK and isolated model bucket, compare digests for an empty file and a file above 100 MB and below 500 MiB. Interrupt and retry an upload. Record the original upload ID and receipt, any retry reservation, and the evidence that incomplete bytes stay hidden. Reconcile the original attempt through the guarded Core transition. Explicit invocation is allowed in isolation. Record how it was triggered, the resulting catalog state and the digest for any completed object. [P03 recovery](../tasks.md#task-p03)

During a multi-file alias load, move the alias and replace a logical file. On URL renewal, compare every downloaded digest to the pinned version. [P06 managed load](../tasks.md#task-p06)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

At P04, give T04 the reproduction recipe, redacted receipts and expected digests. Reconcile or explicitly retain uncertain uploads, revoke test signing credentials and retire the isolated bucket once its remaining objects are accounted for. [P04 handoff](../tasks.md#task-p04)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/artifact-transfer.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
