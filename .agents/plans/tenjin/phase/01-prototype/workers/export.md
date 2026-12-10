# Prototype · Export Worker

Status: proposed. Private export Workflow host with application exports R2 binding.

## Capability

Prove bounded pages, retry-safe chunks and manifest-before-ready recovery using deterministic fixtures.

## Dependencies and interfaces

T02 Core.ExportRead/Core.ExportState, isolated APP_EXPORTS and EXPORT_WF.

## Exit evidence

T06 verifies duplicate start, interrupted chunk, verified manifest and inaccessible partial output. Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Retain manifest and fault recipe for M06; retire isolated jobs, instances and partial output according to fixture policy.

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/export.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
