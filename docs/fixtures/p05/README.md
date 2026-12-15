# P05 local scoped identity slice

This local slice starts from Tenjin main `579bcb1b43f694cc708b98144083535bc7a24f93` and the MLflow 3.18.0 P01 oracle. The Gateway exposes an experiment read and tag write using the pinned MLflow routes. It passes only the original bearer and content type to the Core service binding. Core hashes the bearer and checks its live credential, expiry, resource and action against D1. A single guarded SQL statement authorizes and commits a tag write. No caller-supplied identity header is trusted.

The local multipart-create path represents an experiment scope for the P05 denial check. A permitted upload returns `501 NOT_IMPLEMENTED`, and a denied upload returns `403` without a grant. P07 must establish actual artifact ownership, signed short-lived delegation, a transfer service and presigned grant issuance. The local schema and synthetic credential are fixtures for this slice, not a credential provisioning or deployment system. There are no hosted resources or webhook bindings.

## Reproduce

- Run `node --test tests/p05/identity.test.mjs` with Node 26. The tests use disposable in-memory SQLite and inspect the resulting state.
- Run `MINIFLARE_MODULE=/absolute/path/to/miniflare/dist/src/index.js node tests/p05/workerd.mjs` with Miniflare `5.20261129.0-beta` available. The check uses `workerd` with local D1, two Workers and a service binding. Its compatibility date is `2026-12-06`, the latest supported by the installed runtime used for this run.
- Run `python3 .github/scripts/check-docs.py` for the repository documentation check.

## Observed results

The Node checks passed for an allowed read and tag write, denied foreign reads and writes, denied foreign transfer, malformed and unknown credentials, revocation, expiry, unavailable Core and unsupported routes. Database readback showed no foreign write or grant. The Workers runtime check independently passed an allowed write, denied foreign write and transfer, and denied write after revocation against local D1. Both test environments use synthetic credentials and discard local state at shutdown.

P02 still needs the full stock SDK tracking path. P07 needs a real scoped transfer and grant path, including an independent check of denied grant issuance against that implementation. Hosted identity, issuer/key custody, deadline propagation, provisioning, expiry under concurrent requests, full API compatibility and hosted qualification remain open. Do not deploy this fixture as a production identity system.
