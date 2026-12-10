# Tenjin design and delivery plan

Status: proposed design · Baseline: greenfield Tenjin, MLflow 3.18.0 · Target: one internal organization on Cloudflare Workers.

Tenjin tracks experiments and registers models while preserving the pinned MLflow Python SDK workflows. The design retains the Registry and Experiments views, adds shared search and settings, and uses D1 and R2 for metadata and artifacts.

[Product requirements](PRD.md) · [Technical specification](SPEC.md) · [MLflow and alternatives research](research/mlflow.md) · [Recommended Worker seams](worker-seams/index.md) · [Historical seam inventory](seams/index.md) · [Feature tracks](FEATURES.md) · [Delivery plan](PLAN.md) · [Roadmap](ROADMAP.md) · [Decisions](adrs/README.md) · [Status board brief](status-board.md)

[PoC](phase/00-poc/plan.md) · [Prototype](phase/01-prototype/plan.md) · [MVP](phase/02-mvp/plan.md) · [Production](phase/03-production/plan.md)

These documents are proposals and test plans. A gate is open until evidence identifies the candidate version, environment, operation and observed result. Plan ADRs may be promoted into `docs/adrs/` after a project decision. Enduring specifications may move to `docs/src/tenjin/` with their links updated.

The Worker specifications and flow ledger describe the proposed topology below. The earlier three-Worker seam bundle records the historical baseline. [Worker specifications](worker-seams/architecture.md) · [Flow ledger](worker-seams/flows.md)

The [further seam decision criteria](PLAN.md#further-seam-decisions) identify potential extra Workers, their evidence and invariants. The candidates remain conditional and the recommended topology is unchanged.

## Production release at a glance

M04 supplies the hosted MVP workload and evidence. On the named Production candidate, O04 reviews capacity against approved targets, independent-store restore, mixed-version rollback, applicable lifecycle and credential rotation, and on-call alert delivery with optional application telemetry off. It reruns C-01 through C-08, C-11 and the applicable C-09 branches. [Product release outcomes](PRD.md#production-release-criteria-by-worker) · [Technical release criteria and rehearsals](SPEC.md#production-c-10-release-criteria) · [C-10 evidence record](phase/03-production/tasks.md#c-10-evidence-record)

| Worker | C-10 release check |
| --- | --- |
| SSR UI | Both authenticated views meet targets, preserve user scope after restore, survive rollback and remain usable during an optional-panel outage. |
| MLflow Gateway | The stock SDK preserves its contract under load and across revisions. Revoked CI access stays denied, and a lost create response causes no second automatic allocation. |
| Metadata Core | Mixed D1 and relay traffic meets targets. Restore verifies permissions, pins, version allocation, search and one atomic delivery record per subscriber. Stale claims and late updates cannot reverse terminal outcomes. |
| Artifact Transfer | Both buckets meet transfer targets. Pinned digests survive alias, URL and tier changes. Reconciliation preserves a completed upload after a lost catalog write and abort. Purge reopens last. |
| Webhook Delivery | Backlog drains on time for signed and unsigned deliveries. Retries preserve delivery IDs. Uncertain sends require audited disposition and authorized replay gets a new generation. |
| Export | Concurrent exports meet targets alongside interactive traffic. Restore and rollback recover the original verified job. Partial, mismatched and revoked downloads are denied. |
| Optional Assistant | **Every candidate** runs C-09 disabled without provider credentials, including after rollback. Verify the disabled result and zero provider calls. **Enabled deployments** also retain C-09 enabled and qualify provider latency, quota contention and outage denial, credential rotation, current tool permissions and admission recovery. |

For a disabled-only deployment, record provider load, quota contention, provider credential rotation and enabled-state recovery as inapplicable. When enabled, a retry across rollback and UTC midnight must preserve one charge and at most one initial provider dispatch. The PRD gives the conditions for reopening dispatch. [Assistant qualification by mode](PRD.md#assistant-qualification-by-mode)
