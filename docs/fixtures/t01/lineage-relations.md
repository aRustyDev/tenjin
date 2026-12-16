# T01 lineage oracle

This local subset of the [prototype matrix](../../../.agents/plans/tenjin/worker-seams/contracts.md#mlflow-3180-public-routes) uses the [P01 lock](../../../scripts/p01/requirements.lock) and the [P04 handoff](../p07-r2/p04-handoff.md). Run with a clean Python 3.12 environment and no hosted credentials from the repository root.

```sh
MLFLOW_ENABLE_TELEMETRY=false NO_PROXY=127.0.0.1 python -B scripts/t01/lineage_relations.py
```

The fixture launches a disposable loopback MLflow 3.18.0 server with SQLite. It creates a synthetic dataset input, run, logged model and Registry version. A fresh client verifies the relationships before replacing allocated identifiers with stable labels in [the snapshot](lineage-relations.json). The probe records top-level wire field names, status and error code. Retry labels are Gateway policy. The three negative controls exercise a missing run, duplicate experiment and immutable parameter. The failed overwrite must preserve the original value.

This supplemental probe can coexist with the separate route ledger and direct-link oracle. The snapshot characterizes upstream behavior. The optional `--require-model-id` check asserts literal `model_id` readback and exits nonzero on the pinned baseline. The direct `models:/<logged-model-id>` URI gate is captured separately in [lineage.json](lineage.json). Reverse linkage is a cross-check.

The SDK sends `model_id` on version creation. The returned Registry version has a null model ID. Compare the source with the logged model artifact location, compare both run IDs and check the reverse `mlflow.modelVersions` name and version on the logged model. Compare version numbers as strings across serializer representations. T02 and M02 should allocate their own IDs and verify these edges locally before comparing labels.

The local CI job reproduces the pinned upstream snapshot. The direct-link URI decision and oracle are recorded in [the primary fixture](README.md). A green snapshot comparison means the observation is reproducible.

The default invocation compares with the checked-in snapshot. Only use `--write` to regenerate the upstream baseline deliberately, then review the diff and replay without that flag. No webhook, delivery binding, remote bucket, or deployed Tenjin service participates. The isolated PoC has a separate P04 acceptance. Remaining routes, per-route rejection and retry behavior and candidate comparisons remain open through T08.
