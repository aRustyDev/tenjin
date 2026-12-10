# Production · Metadata Core Worker

Status: proposed. Private D1 authority and outbox owner.

## Capability

Qualify mixed ingestion, registry, scoped search, export and relay, then restore and reopen metadata.

## Dependencies and interfaces

Use the M04 pilot workload and protected recovery receipts. In rehearsal D1, establish the M02 dataset input, run, logged model and Registry version before choosing the restore point. Record their label-to-ID mapping. For the interrupted upload, retain the original reservation, generation, completion intent and expected terminal outcome. [M02 hosted comparisons](../../02-mvp/tasks.md#m02-hosted-comparisons) · [M04 handoff](../../02-mvp/tasks.md#task-m04)

## Exit evidence

**O01 capacity.** Measure commit latency, storage headroom and relay backlog under the approved mix of ingestion, Registry writes, scoped search and export paging. [Core qualification](../plan.md#metadata-core)

**O02 restore.** Restore D1 behind R2 and Workflow state. Choose a point that includes the labeled lineage records and upload completion intent, before catalog publication. Before reopening metadata, verify the run's dataset input, the logged model's source run and the Registry version's model reference. Check current revocations, version allocation, source pins, FTS and atomic fan-out to each intended subscriber. After reopening, compare those relationships with Gateway's SDK readback. For the completed R2 generation, process the competing SDK abort and reconciliation through guarded Core transitions. Expect one verified publication for the original attempt and a terminal catalog receipt matching Transfer's digest evidence. Keep unverified generations fenced. [O02 restore](../tasks.md#task-o02)

**O03 rollback.** During rollout and after reversal, compare the labeled relationships returned to prior and candidate callers with the durable records. Switch versions with R2 complete and D1 publication outstanding. After the SDK abort and repeated reconciliation, verify the catalog records the original generation, one publication and the same terminal outcome. Reject stale claims and verify a late relay mark preserves delivery success. [O03 rollback](../tasks.md#task-o03)

Retain separate O02 and O03 results for O04, which follows O03 and O05. Identify the named candidate and environment, M04 source case, recovery point or version pair, expected and observed results, redacted evidence, owner and gate disposition. For O02, measure data loss and authorized reopening time for metadata reads and writes against approved objectives. A missing result, failed invariant or missed objective keeps the affected gate open. [C-10 evidence record](../tasks.md#c-10-evidence-record)

## Temporary components and retirement

After O04 records the decision and retains evidence, revoke temporary database access. Retire disposable lineage rows and the rehearsal database when dependent readers, pins and outstanding work are accounted for and no recovery dependency remains. Keep protected receipts, recovery points and compatible schema readers for as long as recovery or rollback requires them. Record the reason and owner for each retained fixture. [O04 release and retirement](../plan.md#release-decision-and-retirement)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/core.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
