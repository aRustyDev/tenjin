# MLflow architecture and Cloudflare fit

## Evidence and scope

The repository contains a README and license, with no implementation baseline. MLflow 3.18.0 is the selected compatibility reference. The following descriptions are upstream behavior or proposed design, not evidence of a working Tenjin service.

MLflow's tracking server exposes REST endpoints and hosts its UI. Its backend store keeps experiment, run and registry metadata, while a separate artifact store handles files. The 3.18.0 FastAPI app wraps Flask handlers, and tracking and registry stores use SQLAlchemy. Python Workers support FastAPI through Pyodide, but Cloudflare SQLite access uses bindings with different APIs and transaction constraints. A native server needs new handlers and persistence logic. [Architecture](https://mlflow.org/docs/latest/self-hosting/architecture/overview/) · [Server entry point](https://raw.githubusercontent.com/mlflow/mlflow/v3.18.0/mlflow/server/fastapi_app.py) · [Tracking store](https://raw.githubusercontent.com/mlflow/mlflow/v3.18.0/mlflow/store/tracking/sqlalchemy_store.py) · [Python Workers](https://developers.cloudflare.com/workers/languages/python/how-python-workers-work/)

## Flows

1. SDK creates an experiment and run, then logs immutable params, mutable tags, metrics and artifact references through the server. Metric history is separate from the latest metric used for display and filtering.
2. SDK uploads run or logged-model artifacts through the artifact repository. The 3.18 client supports capability discovery and presigned-only multipart transfers. Tenjin must provide the exact capabilities and multipart responses that client consumes.
3. A logged model belongs to an experiment and can link to its run. A registered model has versions with source URIs and mutable aliases. The SDK resolves `models:/name@alias` or a numbered version to the download URI before using an artifact repository.
4. Registry mutations can produce webhooks. MLflow documents HMAC-SHA256 signatures and event types. Delivery and registration must remain independently recoverable in the proposed implementation.

[MLflow REST](https://mlflow.org/docs/latest/api_reference/rest-api.html) · [Artifact client](https://raw.githubusercontent.com/mlflow/mlflow/v3.18.0/mlflow/store/artifact/http_artifact_repo.py) · [Model URI resolver](https://raw.githubusercontent.com/mlflow/mlflow/v3.18.0/mlflow/store/artifact/models_artifact_repo.py) · [Webhooks](https://mlflow.org/docs/latest/self-hosting/webhooks/)

## Alternatives

| Candidate | Features | Conversion implications |
| --- | --- | --- |
| MLflow | Tracking, model lineage, versions, aliases, artifacts, webhooks and a React UI. | Strongest SDK and feature alignment. The client and selected UI provide useful contracts. |
| ClearML | Tasks, experiments, models, agents and orchestration. | Its server also depends on MongoDB, Elasticsearch and Redis. A native port replaces multiple components and exposes a different client contract. |
| Kubeflow Hub and Pipelines | Hub indexes model metadata and artifacts. Pipelines groups runs into experiments. | Metadata-first registry is a useful design reference. Kubernetes and separate APIs leave tracking and MLflow compatibility to Tenjin. |

[ClearML architecture](https://clear.ml/docs/latest/docs/getting_started/architecture) · [ClearML deployment](https://raw.githubusercontent.com/clearml/clearml-server/master/docker/docker-compose.yml) · [Kubeflow Hub](https://www.kubeflow.org/docs/components/hub/reference/architecture/) · [Kubeflow experiments](https://www.kubeflow.org/docs/components/pipelines/concepts/experiment/)

## Hosting choices

| Choice | Benefit | Cost or open question |
| --- | --- | --- |
| Cloudflare Container running upstream | Highest reuse of Python server and upstream compatibility. | Requires external SQL and persistent artifact services, and retains upstream runtime and lifecycle concerns. Container disk is ephemeral. |
| Python Worker port | Reuses some Python logic and DTO definitions. | SQLAlchemy sessions, filesystem assumptions, packages and synchronous handler behavior require investigation and adaptation to Worker bindings. |
| TypeScript Worker compatibility backend | Native bindings, isolated API boundary and controlled feature subset. | Reimplements semantics and requires differential SDK verification and UI adaptation. Selected as proposed target. |

[Containers](https://developers.cloudflare.com/containers/faq/) · [D1 SQLite](https://developers.cloudflare.com/d1/sql-api/sql-statements/) · [Python packages](https://developers.cloudflare.com/workers/languages/python/packages/)

The upstream UI bootstraps a React client with providers and browser routing. SSR requires a new server entry and audits of browser-only dependencies. Reused source retains applicable Apache 2.0 notices. [UI entry](https://raw.githubusercontent.com/mlflow/mlflow/v3.18.0/mlflow/server/js/src/index.tsx) · [License](https://github.com/mlflow/mlflow/blob/v3.18.0/LICENSE.txt)
