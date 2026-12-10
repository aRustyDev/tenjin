# Product requirements

## Users and outcomes

An engineer can log experiments with the stock MLflow 3.18.0 Python SDK, compare runs, register a model and retrieve its version or alias. An administrator manages access, webhooks, storage profiles, telemetry and an optional assistant. A viewer can discover results and download authorized artifacts. A CI identity can perform explicitly granted tracking and registry operations.

| ID | Requirement | Evidence |
| --- | --- | --- |
| R-01 | Create and search experiments and runs, record params, tags, metrics and metric history, and compare results. | SDK and UI cases C-01, C-02 |
| R-02 | Log models with lineage, create registered models and versions, and resolve aliases. | C-03 |
| R-03 | Upload and retrieve managed artifacts through the stock SDK, including files exceeding Worker request limits. | C-04 |
| R-04 | Search names and descriptions with full text and filter by exact tag key and value across all relevant views. | C-05 |
| R-05 | Separate application exports, model bundles and experiment artifacts into configurable stores. Preserve external model references. | C-06, C-11 |
| R-06 | Administer Registry webhooks with or without a signing secret, and audit webhook and settings changes. | C-07 |
| R-07 | Apply identity and role authorization to browser and machine requests. | C-08 |
| R-08 | When disabled, the Assistant makes zero provider calls. When enabled, it offers read-only access to currently authorized experiment and Registry data within the organization's daily request quota. | C-09 disabled on every candidate, plus C-09 enabled when deployed in that mode |
| R-09 | Qualify each Worker on the named Production candidate against approved capacity and recovery objectives. Demonstrate mixed-version rollback, applicable lifecycle and credential rotation, and on-call alert delivery with optional application telemetry off. | C-10 per Worker. C-11 covers authorized logical export retrieval. |

The initial organization is a single administrative boundary. The GenAI view, experiment traces, prompt registry and upstream scorer APIs are outside the initial product surface. Conventional evaluation metrics and artifacts remain supported. An internal incident board is a later independent service. [Board brief](status-board.md)

## Production release criteria by Worker

The hosted MVP pilot (M04) supplies the baseline workload and cases. The Production release decision (O04) requires evidence from the named candidate. Measure loss and time to reopen against the approved recovery objectives for each capability. A missed target, failed invariant or missing applicable result keeps that gate open. [Production handoff](PLAN.md#forward-execution-and-handoff) · [C-10 evidence record](phase/03-production/tasks.md#c-10-evidence-record)

| Worker | What the release candidate must demonstrate |
| --- | --- |
| SSR UI | Authenticated Registry and Experiments journeys meet latency and error targets. After restore, HTML, hydration, counts and suggestions respect current permissions. Across rollback, an open page loads its original assets and rejects invalid mutations. Only fingerprinted assets enter shared caches. Both views remain usable during an Export or Assistant outage. |
| MLflow Gateway | Under the approved traffic mix, the stock MLflow 3.18.0 SDK receives compatible discovery, fields, errors and pagination across supported Worker revisions, including errors for fenced writes and unsupported proxy transfers. A revoked CI token stays denied after restore. A create response lost after commit causes no second automatic allocation. |
| Metadata Core | Concurrent ingestion, Registry writes, scoped full-text search, export paging and relay meet commit, headroom and backlog targets. Before reopening D1, verify revocations, version allocation, source pins, search results and atomic creation of one delivery record per intended subscriber. Reject stale claims and preserve terminal outcomes when late updates arrive. |
| Artifact Transfer | Both buckets meet signing, transfer and reconciliation targets. Every pinned file retains its digest through alias movement, URL renewal and storage tier transition. Revocation blocks renewal. If R2 completes, the catalog write is lost and the SDK aborts, reconciliation publishes the verified object once. Purge reopens last, after checking exact generations and live references. |
| Webhook Delivery | The backlog drains within target. Signed and unsigned subscriptions and synchronous tests preserve MLflow wire behavior. An unreadable configured signing key suppresses the send. Retries keep the subscriber's delivery ID and late relay or dead-letter receipts preserve success. Hold uncertain external sends for audited disposition. An authorized replay starts a new generation. |
| Export | Generation and downloads meet targets alongside interactive Core traffic. After a lost D1 ready write, independent restore of D1, R2 and Workflow state and mixed-version rollback each recover the original job from its verified chunks and manifest. Withhold partial or mismatched output and deny download after revocation. |
| Optional Assistant | Pass the disabled check on every candidate, including after rollback. An enabled deployment must also pass the quota, authorization, rotation and recovery checks below. |

### Assistant qualification by mode

- **Every candidate.** Exercise disabled mode without provider credentials. Verify the caller receives the disabled result and the provider receives zero calls, including after rollback. For a disabled-only deployment, record provider load, quota contention, provider credential rotation and enabled-state recovery as inapplicable.
- **When enabled.** Retain both C-09 results. Measure quota contention and provider latency near the daily cap, deny admission when quota is unavailable, reauthorize each tool read and verify provider credential rotation. After an admitted request times out, retry with the same actor and request ID across rollback and UTC midnight. The original admission must retain one charge and at most one initial provider dispatch.
- **Before reopening provider dispatch.** Verify current provider approval and tool permissions. Recover trusted admission receipts for the original UTC window. If they cannot be recovered, reject admissions from the affected window and resume in a fresh UTC window. [Technical release criteria](SPEC.md#optional-assistant)
