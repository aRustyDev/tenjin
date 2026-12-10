# Production · MLflow Gateway Worker

Status: proposed. Public SDK endpoint with scoped bearer. No D1 or R2 binding.

## Capability

Qualify the pinned SDK across outgoing and incoming private entrypoints under approved workload.

## Dependencies and interfaces

Use stock MLflow 3.18.0 with the rehearsal Gateway and its supported Core, Transfer and Webhooks entrypoints. From M04, take the pilot traffic mix, M02's labeled lineage reads and the SDK completion and abort observations. Recreate the synthetic lineage through the SDK before choosing the D1 recovery point. Keep the mapping from fixture labels to rehearsal IDs. [M02 hosted comparisons](../../02-mvp/tasks.md#m02-hosted-comparisons) · [M04 handoff](../../02-mvp/tasks.md#task-m04)

## Exit evidence

**O01 capacity.** At the approved SDK traffic mix, verify discovery, fields, errors and pagination. Measure control requests separately from direct R2 transfer. [Gateway qualification](../plan.md#mlflow-gateway)

**O02 restore.** During the write fence, verify the SDK receives a compatible failure. After Core reopens, read the run's dataset input, the logged model's source run and the Registry version's model reference with an authorized CI credential. Compare the three relationships with the M02 labels and Core's restored records. A revoked credential must still fail. When transfer control resumes, record the SDK abort response against the original upload attempt for comparison with Core and Transfer receipts. [O02 restore](../tasks.md#task-o02)

**O03 rollback.** Read the same lineage records through supported outgoing and incoming Gateway/Core combinations during rollout and after reversal. The relationships must match Core at each step. For the in-flight upload, correlate the SDK completion and abort observations with Transfer's generation and Core's terminal receipt. Separately, lose a create response after commit and verify there is no second automatic allocation. [O03 rollback](../tasks.md#task-o03)

Retain separate O02 and O03 results for O04, which follows O03 and O05. Identify the named candidate and environment, M04 source case, recovery point or version pair, expected and observed results, redacted evidence, owner and gate disposition. For O02, record Core's measured loss, its reopening and the elapsed time until the authorized SDK read succeeds against the approved objectives. A missing result, failed invariant or missed objective keeps the affected gate open. [C-10 evidence record](../tasks.md#c-10-evidence-record)

## Temporary components and retirement

After O04 records the decision and retains evidence, revoke rehearsal credentials and retire disposable clients and endpoints. Retire an old service entrypoint only after in-flight work is drained or quarantined, its reader inventory is clear and its rollback window has closed. Keep labeled expectations and redacted receipts through the approved recovery window. Record the reason and owner for each retained fixture. [O04 release and retirement](../plan.md#release-decision-and-retirement)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/gateway.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
