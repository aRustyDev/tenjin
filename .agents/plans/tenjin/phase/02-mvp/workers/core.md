# MVP · Metadata Core Worker

Status: proposed. Private D1 authority and outbox owner.

## Capability

Provide D1 authority for roles, CI grants, audit, tracking, registry, catalog, outbox, export and optional Assistant reads.

## Dependencies and interfaces

T08 and M01 Access/CI, META_DB, HOOK_QUEUE and all named Core interfaces.

## Exit evidence

On hosted bindings, verify that the recreated run references the expected dataset input, the logged model references that run and the Registry version references that model. Compare Core's durable records and the stock SDK readback with the T01/T02 labeled relationships. [M02 hosted comparisons](../tasks.md#m02-hosted-comparisons)

For the same M02 upload attempt, lose D1 publication after R2 completion, then deliver the SDK abort. When the hosted reconciliation Workflow recovers the attempt, compare the terminal catalog state and publication count with T04. Expect one verified publication matching Transfer's object digest. M01/M02/M05/M06/M07 also require C-01–C-08/C-11 evidence for scoped reads, revocation, per-subscriber event receipts and export state.

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Before M07, retain the labeled expectations and redacted catalog receipts, retire staged lineage records and revoke seeded credentials and stage-only grants. Verify pilot bindings exclude test-only fault controls. At M04, hand protected audit evidence, fault receipts and restore/rollback fixtures to O02. Record open exceptions and the disposition of remaining pilot fixtures. [M07 admission](../tasks.md#task-m07) · [M04 post-pilot handoff](../tasks.md#task-m04)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/core.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
