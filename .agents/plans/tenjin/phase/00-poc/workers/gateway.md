# PoC · MLflow Gateway Worker

Status: proposed. Public SDK endpoint with scoped bearer. No D1 or R2 binding.

## Capability

Expose selected SDK tracking, registry and presigned-only artifact control to stock MLflow 3.18.0. Reject unsupported proxy bytes.

## Dependencies and interfaces

P01 oracle and P05 scoped credential, Core.SDK and Artifacts.SDKTransfer on isolated bindings.

## Exit evidence

Use stock MLflow 3.18.0 against the isolated Gateway for C-01/C-03/C-04. Capture discovery, errors and scoped run readback. For the interrupted upload, record the SDK response and distinguish the original attempt from any new reservation on retry. A denied request must produce no transfer grant. [P02 tracking](../tasks.md#task-p02) · [P03 transfer](../tasks.md#task-p03)

Register the committed run's published files and load the model by version and alias. During an alias load, move the alias, replace a logical file and renew an expired URL. Compare the entire listing and all file digests to the original version. A fresh alias lookup must resolve the new version. The dataset-to-version lineage comparison begins at T01. [P06 managed registration](../tasks.md#task-p06)

Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

At P04, retain sanitized SDK responses, expected errors and the recipe for T01/T04. Correlate the client observations with Transfer's receipt before revoking the scoped test credential. [P04 handoff](../tasks.md#task-p04)

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/gateway.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
