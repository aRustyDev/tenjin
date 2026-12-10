# Prototype · Metadata Core Worker

Status: proposed. Private D1 authority and outbox owner.

## Capability

Qualify atomic source, FTS and outbox operations, fenced claims and scoped search.

## Dependencies and interfaces

T01 oracle, isolated META_DB and HOOK_QUEUE with named private bindings. T03–T06 use Core interfaces.

## Exit evidence

In isolated D1, use the T01 fixture labels to verify the run's dataset input, the logged model's source run and the Registry version's model reference. Compare those relationships with the SDK readback through Gateway. T02/T08 also cover concurrent version allocation, immutable params, timeout after commit, claim fencing and scoped search. [T01 lineage fixture](../tasks.md#task-t01) · [T02 transactions](../tasks.md#task-t02)

For T04, lose the D1 publication after Transfer completes in R2, then deliver the SDK abort. Inspect the original reservation and terminal receipt. Core must publish the verified generation once and refuse purge while a live source pin exists. Record the final catalog state and publication count for M02. [T04 artifact recovery](../tasks.md#task-t04)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

At T08, hand M02 the sanitized lineage expectations and catalog receipts. Record open differences and retain any state needed to investigate them. Retire isolated lineage rows, identities, Queue and D1 when their evidence has been preserved and their dependencies are accounted for. [T08 handoff](../tasks.md#task-t08)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/core.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
