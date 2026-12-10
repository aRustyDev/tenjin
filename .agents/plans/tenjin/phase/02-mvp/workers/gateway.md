# MVP · MLflow Gateway Worker

Status: proposed. Public SDK endpoint with scoped bearer. No D1 or R2 binding.

## Capability

Serve advertised Tracking, Registry, Artifact and authorized webhook routes to scoped CI clients.

## Dependencies and interfaces

M01 roles and scoped CI, Core.SDK, Artifacts.SDKTransfer and Webhooks.SDKAdmin.

## Exit evidence

After M01, recreate the T01/T02 lineage fixture through the hosted Gateway with stock MLflow 3.18.0. Read the run's dataset input, the logged model's source run and the Registry version's model reference. Compare the returned relationships with the sanitized fixture labels using the IDs allocated on this candidate. For the hosted recovery case, record the SDK completion and abort observations against the original attempt. M02/M05 also verify discovery and the synchronous webhook test for the C-01–C-08 pilot admission record. [M02 hosted comparisons](../tasks.md#m02-hosted-comparisons) · [M05 webhook qualification](../tasks.md#task-m05)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Before M07, retain sanitized wire results and labeled lineage expectations and replace or revoke staging tokens. At M04, hand the observed pilot SDK workload to O01 and record exceptions and the disposition of any remaining Gateway fixtures. [M07 admission](../tasks.md#task-m07) · [M04 post-pilot handoff](../tasks.md#task-m04)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/gateway.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
