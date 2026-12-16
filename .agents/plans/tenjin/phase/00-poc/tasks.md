# PoC tasks

| ID | Work | Depends on | Acceptance |
| --- | --- | --- | --- |
| <a id="task-p01"></a>P01 | Pin SDK oracle and capture fixtures | none | Pin MLflow 3.18.0 and capture discovery flags, route responses, expected errors and signed/unsigned event fixtures. |
| <a id="task-p05"></a>P05 | Establish isolated scoped identity | P01 | An authorized request reaches its scoped resource. An out-of-scope request produces neither a write nor a transfer grant. |
| <a id="task-p02"></a>P02 | Create experiment and run tracking slice | P01,P05 | C-01 slice. Stock SDK creates an experiment and run, records representative params, metrics and tags, then reads them back. |
| <a id="task-p07"></a>P07 | Create managed artifact transport slice | P01,P05 | Inspect discovery and presigned requests. Only authorized direct transfers reach the isolated bucket. Failed discovery cannot enable byte proxying. |
| <a id="task-p03"></a>P03 | Qualify direct multipart transfer | P07 | C-04 slice. Verify digests for empty and >100 MB but <500 MiB files. Interrupt and retry. Record the original receipt, invisible partial state, reconciliation trigger, guarded Core transition and resulting catalog state. Hand T04 the recipe and expected digests. Explicit invocation is permitted in isolation. |
| <a id="task-p06"></a>P06 | Join managed model registration and load | P02,P03 | C-03 slice. Load a multi-file model by version and alias, move the alias and replace a logical file during the load. Renewal preserves the original digests. A fresh alias load sees the new target. |
| <a id="task-p04"></a>P04 | Record evidence and retire fixtures | P06 | Collect P02/P03/P06 evidence and hand sanitized oracle, receipts, file digests and recipes to T01/T04. Reconcile or retain uncertain uploads, revoke test credentials and record fixture retirement and exceptions. |

All tasks are proposed. Cross-phase IDs refer to earlier [phase task registers](../../ROADMAP.md). Record candidate, environment and evidence before marking a task passed. [Phase plan](plan.md)

Use the [SDK and transfer contracts](../../worker-seams/contracts.md) and [managed-upload transition table](../../worker-seams/recovery.md) for P01–P06. P07 supplies the transport used by P03.

<!-- OBS-v1 -->
## Worker observability acceptance

For PoC, capture local operation, denial and recovery evidence. Require deployed telemetry if hosted. Apply this to each selected role before sign-off. See [Tenjin OBS-v1](../../observability.md#task-observe).
