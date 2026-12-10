# MVP · Export Worker

Status: proposed. Private export Workflow host with application exports R2 binding.

## Capability

Generate a bounded logical export and stream only the verified whole result to currently authorized users.

## Dependencies and interfaces

M01/T06, Core.Browser/ExportState/ExportRead, APP_EXPORTS and EXPORT_WF.

## Exit evidence

M06/M07 pass C-11, recover lost ready write, allow authorized complete download and deny partial/revoked requests. Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Retire staging jobs, chunks and credentials after M07; preserve approved pilot audit receipts and retained outputs.

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/export.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
