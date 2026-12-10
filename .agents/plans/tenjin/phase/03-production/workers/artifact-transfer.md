# Production · Artifact Transfer Worker

Status: proposed. Private managed transfer Worker with model and experiment R2 bindings.

## Capability

Qualify transfer capacity, lifecycle, signing key rotation and independently restored object state.

## Dependencies and interfaces

Use both managed R2 stores, Core.ArtifactState and the hosted reconciliation Workflow. From M04, take M02's HTML report recipe and observed attachment header, upload fault sequence, terminal catalog state, publication count and expected digest. Publish the rehearsal report and reserve a separate upload with a durable completion intent before choosing the D1 recovery point. Keep their distinct generation references and the original upload ID. [M02 hosted comparisons](../../02-mvp/tasks.md#m02-hosted-comparisons) · [M04 handoff](../../02-mvp/tasks.md#task-m04)

## Exit evidence

**O01 and O05.** Measure signing, direct transfer and reconciliation against approved targets for each bucket. Compare all pinned file digests through alias movement, URL expiry and renewal, and transition to Infrequent Access. Rotate signing credentials and verify the model remains retrievable. [Transfer qualification](../plan.md#artifact-transfer)

**O02 restore.** Fence signing and purge. Restore D1 to the point with the original completion intent and no catalog publication, while R2 retains the completed generation. Once recovery processing is authorized, deliver the SDK abort and let the hosted Workflow reconcile the original attempt. Compare the exact generation's digest and Core's final catalog state and count of one verified publication with M02. Quarantine uncertain generations. Reopen signing and downloads per verified generation. For the report, inspect the actual authorized download response for `Content-Disposition: attachment` and pair it with the UI's browser result. Deny fresh URLs after revocation and account for issued URLs through expiry. Reopen purge last, after an exact-generation dry run checks live references and reservations. [O02 restore](../tasks.md#task-o02)

**O03 rollback.** Switch versions between R2 completion and D1 publication. Deliver the SDK abort, repeat reconciliation and correlate Gateway's observations with the original upload ID, unchanged object digest and Core's single publication and terminal receipt. After reversal, check the report responses requested from both the pre-rollback page and a newly rendered page. Both default downloads must carry attachment disposition. The UI records the browser behavior and isolation of any offered preview. [O03 rollback](../tasks.md#task-o03)

Retain separate O02 and O03 results for O04, which follows O03 and O05. Identify the named candidate and environment, M04 source case, recovery point or version pair, expected and observed results, redacted evidence, owner and gate disposition. For O02, compare measured loss and authorized reopening time for signing, downloads and purge with approved objectives. A missing result, failed invariant or missed objective keeps the affected gate open. [C-10 evidence record](../tasks.md#c-10-evidence-record)

## Temporary components and retirement

After O04 records the decision and preserves the evidence, revoke temporary rehearsal access. Retire report objects, upload fixtures and isolated stores only after checking exact generations, live pins, outstanding work and signed-URL expiry. Keep uncertain objects quarantined and preserve generations, receipts and key versions required for rollback or the approved recovery window. Record the reason and owner for each retained fixture. [O04 release and retirement](../plan.md#release-decision-and-retirement)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/artifact-transfer.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
