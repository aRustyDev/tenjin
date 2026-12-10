# Prototype · MLflow Gateway Worker

Status: proposed. Public SDK endpoint with scoped bearer. No D1 or R2 binding.

## Capability

Cover selected method, field, pagination, error and retry-class comparisons against pinned upstream.

## Dependencies and interfaces

P04 fixtures, T01 oracle, Core.SDK and Artifacts.SDKTransfer. Webhooks.SDKAdmin is isolated for T05.

## Exit evidence

With the pinned MLflow 3.18.0 client and upstream server, capture the reads for a synthetic run with a dataset input, a logged model from that run and a Registry version referencing that model. Label the four fixtures. Against the isolated Gateway, read them back through the stock SDK and compare each relationship using the IDs allocated in that environment. Keep the selected route, field, pagination, error and retry comparisons. A create response lost after commit must cause no second automatic allocation. [T01 pinned cases](../tasks.md#task-t01) · [T02 readback](../tasks.md#task-t02)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

At T08, pass the labeled lineage expectations and sanitized wire observations to M02 and the applicable route cases to M05. Record unresolved differences, verify synthetic credentials and test receivers cannot serve pilot traffic, then retire them. [T08 handoff](../tasks.md#task-t08)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/gateway.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
