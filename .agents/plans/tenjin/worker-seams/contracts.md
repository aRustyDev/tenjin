# Interface and compatibility catalog

This is the design contract for the six required Workers and optional Assistant. The [binding inventory](architecture.md) identifies placement, the [state tables](recovery.md) define side effects, and the [operating gates](operations.md) identify the evidence required for a compatibility claim.

## Identity, deadlines and versioning

The UI validates the Access assertion, and Core verifies the original credential and live role on its authentication path. Gateway forwards the SDK bearer only to Core for digest verification. Each ingress discards inbound identity headers. Core executes local metadata operations directly or issues a signed v1 grant containing issuer, key ID, subject, org, audience, action, resource, request ID and expiry. Only Core holds the signing key. Private recipients pin the issuer and allowed verification keys and reject an unknown key, audience or expired grant. Publish the new verification key before issuance, preserve the previous one through the maximum grant lifetime and clock allowance, and remove a compromised key immediately. Recheck scope in Core at protected commits and before signing, download, replay and tool reads.

Use a fresh grant on a new public request. Carry one absolute deadline through synchronous hops. Bound the delegated grant by both that deadline and the configured short grant TTL. Streaming has a separate transfer lifetime and idle timeout. Cut off new external attempts when the remaining deadline cannot accommodate them. Preserve durable outcomes across disconnects. Scheduled tasks and consumers use their own named binding and a Core-validated job or delivery claim. They cannot reuse an expired user grant. Export pages and downloads recheck the initiating or downloading principal as appropriate.

Internal v1 requests name operation, resource, request ID and deadline. Mutating background calls also carry a stable operation ID and claim fence. Replies carry the allowed projection or a typed invalid, denied, missing, conflict, unavailable, or ambiguous outcome. A deadline on a write prompts a state lookup where an operation ID exists. Private versions overlap while queues and Workflows drain. An unknown message version is quarantined and reported. Time budgets, lease expiry, retry ceilings and retention are recorded per environment before pilot sign-off. [Operating requirements](operations.md)

## Named interfaces and infrastructure

| Caller → owner or binding | Input → output or durable effect | Failure and acceptance |
| --- | --- | --- |
| Browser → SSR UI → ASSETS | Access-scoped page or browser command → private SSR response. Only fingerprinted static assets may use a shared cache. | Auth expiry restarts sign-in. CSRF failure has no effect. F00–F01, F07, C-05/C-08 |
| UI → Core.Browser | Assertion, action and resource → scoped search/detail, settings or narrow grant. Admin submits an export with a request ID and reads its job status here. | Enforce scope before counts, suggestions and pagination. A repeated export submission with the same principal, request ID and parameters returns its job. F00–F03, F07/F09, C-01/C-03/C-05/C-08 |
| SDK → Gateway → Core.SDK | Bearer, method and resource → pinned metadata response or delegated grant. | Unknown commit follows the route's retry class below. F00–F05, F07, C-01–C-08 |
| UI/Gateway → Artifacts.BrowserTransfer / Artifacts.SDKTransfer | Scoped grant and root/path, upload ID or pinned version → visible list, part credentials, status or exact-generation GET. | Check scope before issuing any URL. Competing completion and abort use the upload ledger. F04–F06, C-03/C-04/C-06/C-08 |
| Transfer → Core.ArtifactState | Resource, generation, upload ID, expected state and claim → reservation, verified catalog projection, publish or purge receipt. | A stale claim cannot advance the pointer. F03–F06, C-03/C-04/C-06 |
| Transfer → MODEL_WEIGHTS / RUN_ARTIFACTS, client → R2 | Bucket-specific credentials and immutable key → R2 multipart operation or time-limited direct GET/PUT. External references are returned for caller resolution. | Scope credentials by bucket. Reauthorize renewals for the same pinned root. F04–F06, C-04/C-06/C-08 |
| Transfer Cron → RECONCILE_WF | Bounded scan window/instance ID → reconcile eligible Core claims through the host Worker. | Retry the same instance or reclaim with a newer fence. Retain uncertain objects. F06, C-04/C-10 |
| Core → META_DB | Authorized command, expected state → atomic source, index, audit and supported outbox writes, or scoped projection. | Report success only after commit. Reject stale or failed preconditions. F00–F10, C-01–C-10 |
| Core Cron → HOOK_QUEUE | Committed delivery lease → v1 message containing delivery ID and schema version. | Retry uncertain publication using the same ID. F08, C-07/C-10 |
| UI/Gateway → Webhooks.BrowserAdmin / Webhooks.SDKAdmin | Admin grant or explicit CI webhook scope, webhook command or synchronous test → redacted config or pinned test result. | Do not retry a timed-out test automatically. Report receiver failure through the test result. F07, C-07/C-08 |
| Queue or DLQ → Webhook Delivery → Core.HookState | Delivery ID and schema → fenced claim and current approval, then durable receipt before ack/retry. Admin operations use the authorized webhook configuration and replay methods on the same Core entrypoint. | Preserve successful terminal records across duplicate or reordered messages. F07–F08, C-07/C-10 |
| Delivery → HOOK_SECRET_VAULT / approved HTTPS receiver | Webhook ID and secret version → transient signing material when configured. Delivery ID, timestamp and event bytes → receiver response class. | A missing configured secret blocks the send. Unsigned mode bypasses the vault read. F07–F08, C-07/C-08 |
| Export Cron → Core.ExportState / EXPORT_WF | Schedule occurrence or existing job → one claimed job and stable Workflow instance. Manual jobs originate at Core.Browser. | Dedup by schedule and occurrence or admin request ID. Recover a job committed before Workflow startup. F09, C-06/C-10 |
| Export → Core.ExportRead / Core.ExportState / APP_EXPORTS | Job, cursor, bounds and scope → page, immutable chunks, verified manifest and conditional ready receipt. | Reconcile a lost ready write. Keep Workflow checkpoints free of row bodies. F09, C-06/C-08/C-10/C-11 |
| UI → Export.Download | Fresh grant and job ID → completed export stream after current scope check. | Withhold partial, expired or unauthorized exports. F09, C-06/C-08/C-11 |
| UI → Assistant.Ask / Assistant → Core.AssistantRead | Grant, actor-bound request ID, transient question → admission settings and allowed fields per tool call, then transient answer or admission status. | Disabled returns feature unavailable. Recheck every tool read. F10, C-08/C-09 |
| Assistant → DAILY_ORG_QUOTA / approved provider | Org, UTC window, actor, ID and cap → one admission receipt. New admission authorizes one provider dispatch. | Quota failure denies admission. Provider timeout consumes it. F10, C-09 |

## MLflow 3.18.0 public routes

Each row is a proposed supported route unless marked deferred. Prefix the listed paths with `/api/2.0`. The discovery exception is `GET /api/3.0/mlflow/server-info`. Authenticate discovery and return `multipart_uploads_enabled`, `multipart_downloads_enabled` and `artifacts_presigned_only` as true for the qualified transport. Advertise only capabilities served by the candidate. Discovery failure can lead the stock client to try a proxy path. Reject unsupported proxy transfers explicitly and keep bytes out of the Gateway. Test that failure separately from healthy discovery. [Pinned discovery logic](https://github.com/mlflow/mlflow/blob/v3.18.0/mlflow/store/artifact/http_artifact_repo.py)

All SDK routes use a revocable, operation-scoped bearer. Core.SDK owns tracking and Registry metadata, Artifacts.SDKTransfer owns managed artifact control, and Webhooks.SDKAdmin requires an explicit webhook scope. Read endpoints enforce the same resource authorization as writes. GET uses path/query fields and mutations accept the pinned path/body fields. Use the linked proto request and its nested Response as the field, validation and serialization contract. Fields listed below are wire names. Repeated fields, defaults, omitted fields, 64-bit representation and nested types follow the pinned serializer. Pages return the upstream continuation field when defined and use the upstream filter and sort grammar. UI search has a separate grammar.

Errors use JSON `error_code` and `message` and the pinned status mapping. Cover invalid field, missing entity, name conflict, authorization failure and temporary unavailability per applicable route. Compare endpoint-specific business failures with the pinned server, including duplicate creates, immutable parameter conflicts, lifecycle filters, and empty pages. Known deferred operations return 501/NOT_IMPLEMENTED. Unknown paths return 404/ENDPOINT_NOT_FOUND. Never expose raw credential, query, receiver or artifact data in errors. [Pinned MLflow errors](https://github.com/mlflow/mlflow/blob/v3.18.0/mlflow/exceptions.py)

**Retry classes.** Read repeats after reauthorization. Create and effect have ambiguous outcomes after a lost response and the Gateway never repeats them automatically. For a named create the client can look up the name. For run/model-version allocation return the pinned error without inventing a client idempotency key. Set and delete preserve upstream outcomes on repetition, including missing entities. A batch or metric append uses upstream duplicate, validation and latest-value semantics. Upload follows the [durable transfer receipt](recovery.md). Synchronous webhook test is an external effect.

### Tracking and logged models

[MLflow 3.18.0 protocol definitions](https://github.com/mlflow/mlflow/blob/v3.18.0/mlflow/protos/service.proto)

| Method and path | Request fields, including path variables | Success fields | Retry |
| --- | --- | --- | --- |
| GET `/mlflow/experiments/get-by-name` | `experiment_name` | `experiment` | read |
| POST `/mlflow/experiments/create` | `name`, `artifact_location`, `tags` | `experiment_id` | create |
| POST `/mlflow/experiments/search` | `max_results`, `page_token`, `filter`, `order_by`, `view_type` | `experiments`, `next_page_token` | read |
| GET `/mlflow/experiments/search` | `max_results`, `page_token`, `filter`, `order_by`, `view_type` | `experiments`, `next_page_token` | read |
| GET `/mlflow/experiments/get` | `experiment_id` | `experiment` | read |
| POST `/mlflow/experiments/delete` | `experiment_id` | `{}` | delete |
| POST `/mlflow/experiments/restore` | `experiment_id` | `{}` | set |
| POST `/mlflow/experiments/update` | `experiment_id`, `new_name` | `{}` | set |
| POST `/mlflow/experiments/set-experiment-tag` | `experiment_id`, `key`, `value` | `{}` | set |
| POST `/mlflow/experiments/delete-experiment-tag` | `experiment_id`, `key` | `{}` | delete |
| POST `/mlflow/runs/create` | `experiment_id`, `user_id`, `run_name`, `start_time`, `tags` | `run` | create |
| POST `/mlflow/runs/update` | `run_id`, `run_uuid`, `status`, `end_time`, `run_name` | `run_info` | set |
| POST `/mlflow/runs/delete` | `run_id` | `{}` | delete |
| POST `/mlflow/runs/restore` | `run_id` | `{}` | set |
| GET `/mlflow/runs/get` | `run_id`, `run_uuid` | `run` | read |
| POST `/mlflow/runs/search` | `experiment_ids`, `filter`, `run_view_type`, `max_results`, `order_by`, `page_token` | `runs`, `next_page_token` | read |
| POST `/mlflow/runs/log-metric` | `run_id`, `run_uuid`, `key`, `value`, `timestamp`, `step`, `model_id`, `dataset_name`, `dataset_digest` | `{}` | batch |
| POST `/mlflow/runs/log-parameter` | `run_id`, `run_uuid`, `key`, `value` | `{}` | set |
| POST `/mlflow/runs/set-tag` | `run_id`, `run_uuid`, `key`, `value` | `{}` | set |
| POST `/mlflow/runs/delete-tag` | `run_id`, `key` | `{}` | delete |
| GET `/mlflow/metrics/get-history` | `run_id`, `run_uuid`, `metric_key`, `page_token`, `max_results` | `metrics`, `next_page_token` | read |
| POST `/mlflow/runs/log-batch` | `run_id`, `metrics`, `params`, `tags` | `{}` | batch |
| POST `/mlflow/runs/log-inputs` | `run_id`, `datasets`, `models` | `{}` | batch |
| POST `/mlflow/runs/outputs` | `run_id`, `models` | `{}` | batch |
| POST `/mlflow/logged-models` | `experiment_id`, `name`, `model_type`, `source_run_id`, `params`, `tags` | `model` | create |
| GET `/mlflow/logged-models/{model_id}` | `model_id` | `model` | read |
| POST `/mlflow/logged-models/search` | `experiment_ids`, `filter`, `datasets`, `max_results`, `order_by`, `page_token` | `models`, `next_page_token` | read |
| PATCH `/mlflow/logged-models/{model_id}` | `model_id`, `status` | `model` | set |
| DELETE `/mlflow/logged-models/{model_id}` | `model_id` | `{}` | delete |
| PATCH `/mlflow/logged-models/{model_id}/tags` | `model_id`, `tags` | `model` | set |
| DELETE `/mlflow/logged-models/{model_id}/tags/{tag_key}` | `model_id`, `tag_key` | `{}` | delete |
| POST `/mlflow/logged-models/{model_id}/params` | `model_id`, `params` | `{}` | set |
| GET `/mlflow/artifacts/list` | `run_id`, `run_uuid`, `path`, `page_token` | `root_uri`, `files`, `next_page_token` | read |
| GET `/mlflow/logged-models/{model_id}/artifacts/directories` | `model_id`, `artifact_directory_path`, `page_token` | `root_uri`, `files`, `next_page_token` | read |

### Registry models, versions and aliases

[MLflow 3.18.0 protocol definitions](https://github.com/mlflow/mlflow/blob/v3.18.0/mlflow/protos/model_registry.proto)

| Method and path | Request fields, including path variables | Success fields | Retry |
| --- | --- | --- | --- |
| POST `/mlflow/registered-models/create` | `name`, `tags`, `description`, `deployment_job_id` | `registered_model` | create |
| POST `/mlflow/registered-models/rename` | `name`, `new_name` | `registered_model` | set |
| PATCH `/mlflow/registered-models/update` | `name`, `description`, `deployment_job_id` | `registered_model` | set |
| DELETE `/mlflow/registered-models/delete` | `name` | `{}` | delete |
| GET `/mlflow/registered-models/get` | `name` | `registered_model` | read |
| GET `/mlflow/registered-models/search` | `filter`, `max_results`, `order_by`, `page_token` | `registered_models`, `next_page_token` | read |
| POST `/mlflow/registered-models/set-tag` | `name`, `key`, `value` | `{}` | set |
| DELETE `/mlflow/registered-models/delete-tag` | `name`, `key` | `{}` | delete |
| POST `/mlflow/model-versions/create` | `name`, `source`, `run_id`, `tags`, `run_link`, `description`, `model_id` | `model_version` | create |
| PATCH `/mlflow/model-versions/update` | `name`, `version`, `description` | `model_version` | set |
| DELETE `/mlflow/model-versions/delete` | `name`, `version` | `{}` | delete |
| GET `/mlflow/model-versions/get` | `name`, `version` | `model_version` | read |
| GET `/mlflow/model-versions/search` | `filter`, `max_results`, `order_by`, `page_token` | `model_versions`, `next_page_token` | read |
| POST `/mlflow/model-versions/set-tag` | `name`, `version`, `key`, `value` | `{}` | set |
| DELETE `/mlflow/model-versions/delete-tag` | `name`, `version`, `key` | `{}` | delete |
| POST `/mlflow/registered-models/alias` | `name`, `alias`, `version` | `{}` | set |
| GET `/mlflow/registered-models/alias` | `name`, `alias` | `model_version` | read |
| DELETE `/mlflow/registered-models/alias` | `name`, `alias` | `{}` | delete |
| GET `/mlflow/model-versions/get-download-uri` | `name`, `version` | `artifact_uri` | read |

### Managed artifact control

[MLflow 3.18.0 protocol definitions](https://github.com/mlflow/mlflow/blob/v3.18.0/mlflow/protos/mlflow_artifacts.proto)

| Method and path | Request fields, including path variables | Success fields | Retry |
| --- | --- | --- | --- |
| GET `/mlflow-artifacts/artifacts` | `path` | `files` | read |
| DELETE `/mlflow-artifacts/artifacts/{artifact_path...}` | `artifact_path` | `{}` | delete |
| POST `/mlflow-artifacts/mpu/create/{artifact_path...}` | `artifact_path`, `path`, `num_parts` | `upload_id`, `credentials` | upload |
| POST `/mlflow-artifacts/mpu/complete/{artifact_path...}` | `artifact_path`, `path`, `upload_id`, `parts` | `{}` | upload |
| POST `/mlflow-artifacts/mpu/abort/{artifact_path...}` | `artifact_path`, `path`, `upload_id` | `{}` | upload |
| GET `/mlflow-artifacts/presigned/{artifact_path...}` | `artifact_path` | `url`, `headers`, `file_size` | read |

### Registry webhook administration

[MLflow 3.18.0 protocol definitions](https://github.com/mlflow/mlflow/blob/v3.18.0/mlflow/protos/webhooks.proto)

| Method and path | Request fields, including path variables | Success fields | Retry |
| --- | --- | --- | --- |
| POST `/mlflow/webhooks` | `name`, `description`, `url`, `events`, `secret`, `status` | `webhook` | create |
| GET `/mlflow/webhooks/{webhook_id}` | `webhook_id` | `webhook` | read |
| GET `/mlflow/webhooks` | `max_results`, `page_token` | `webhooks`, `next_page_token` | read |
| PATCH `/mlflow/webhooks/{webhook_id}` | `webhook_id`, `name`, `description`, `url`, `events`, `secret`, `status` | `webhook` | set |
| DELETE `/mlflow/webhooks/{webhook_id}` | `webhook_id` | `{}` | delete |
| POST `/mlflow/webhooks/{webhook_id}/test` | `webhook_id`, `event` | `result` | effect |

Managed transfers use the pinned multipart request/response, including part number, URL and optional signed headers on issuance, and ETags on completion. The client may echo URLs in a completion body. Discard them. Empty files still request a part. Resolve the SDK's root-path variants as well as nested paths. The presigned GET response includes required headers and file size when available. Qualify range requests and URL renewal on the original snapshot. Tracking-side artifact listing reads the authorized Core catalog. [Pinned artifact client](https://github.com/mlflow/mlflow/blob/v3.18.0/mlflow/store/artifact/http_artifact_repo.py)

The initial compatibility claim excludes byte-proxy GET/PUT on `/mlflow-artifacts/artifacts/{artifact_path...}`, deprecated stages and latest-by-stage, legacy run model metadata logging, bulk UI metric history, scorer, tracing, prompts, evaluation-dataset management, and MLflow Gateway/budget operations. Dataset inputs and logged-model outputs use the listed run lineage routes. Unlisted routes carry no compatibility claim. Qualify both supported Registry webhook modes and the synchronous test response with the pinned server. On update, preserve the configured secret when its field is omitted. An unsigned subscription still requires an approved HTTPS destination. [Pinned webhook definition](https://github.com/mlflow/mlflow/blob/v3.18.0/mlflow/protos/webhooks.proto)

## Inventory traceability

| Historical contract | Current path | Flows and release evidence |
| --- | --- | --- |
| int-sdk | SDK → Gateway → Core.SDK or delegated private interface | F00–F05, F07 · C-01–C-08 |
| int-ui | Browser → UI → Core.Browser and authorized private interfaces | F00–F01, F05, F07, F09–F10 · C-03/C-05/C-07/C-08/C-09 |
| int-data | Core → META_DB | F00–F10 · C-01–C-10 |
| int-artifact | Transfer → Core.ArtifactState and private R2 buckets, client → signed R2 | F03–F06 · C-03/C-04/C-06/C-08 |
| int-relay | Core scheduled relay → HOOK_QUEUE | F03/F08 · C-07/C-10 |
| int-delivery | Queue/DLQ → Delivery → Core.HookState, vault when configured, receiver | F07–F08 · C-07/C-08/C-10 |
| int-workflow | Export and Transfer schedules → owned Workflows → restricted Core state | F06/F09 · C-04/C-06/C-10 |
| int-quota | Assistant → org/day quota DO | F10 · C-09 |
| int-provider | Assistant → approved connection, tool reads → Core.AssistantRead | F10 · C-08/C-09 |

[Historical inventory](../seams/index.md#contracts) · [Flow ledger](flows.md) · [Acceptance cases](../ROADMAP.md)
