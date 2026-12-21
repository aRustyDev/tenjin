# T04 local publication recovery

Run `node --test tests/t04/publication-recovery.test.mjs` with loopback access.
This uses synthetic bytes, an in-memory SQLite adapter, a loopback storage fixture,
and the real Gateway, Core and Transfer modules. It injects an actual catalog
publication failure after storage completion, delivers the SDK-shaped abort,
expires the claim and reconciles twice. It checks one publication, matching
SHA-256, attachment disposition from the fixture byte origin and a registered
version foreign-key pin. The fixture, database and loopback listener are disposed.

This does not qualify D1 or R2, a hosted Workflow, the stock SDK abort client,
multiple storage profiles, external URIs, provider attachment headers or the
hosted purge operation. The foreign-key assertion proves only catalog
deletion is prevented while a source pin exists. Complete those proofs for T04.

The local profile test adds independently simulated storage bindings and checks
that the signed operation fixes the selected profile. Unrecognized or missing
bindings fail closed. The joined fixture below exercises Core reservation and
profile selection with both local bindings.
`node --test tests/t04/profile.test.mjs` also exercises a fixture-only validator
for credential-free external references with a caller-provided scheme allowlist.
The separate Registry checks below use no external requests.

## Profiled generations and stock SDK recovery

Migration `0006_storage_profiles.sql` adds a nullable profile to each upload.
With `PROFILE_ROUTING=1`, Core derives the profile from the source run and its
logged-model directory, persists it with the reservation, and includes it in
every signed Transfer operation. Generations predating the migration retain the
legacy binding. Enable the option only when the migration, lineage schema and
both profile bindings are present. Missing dependencies fail closed.

Run `node --test tests/t04/profile.test.mjs tests/t04/publication-recovery.test.mjs tests/t04/r2-attachment.test.mjs`
after `npm ci`, and run `MINIFLARE_MODULE=/path/to/miniflare/dist/src/index.js P07_PYTHON=/path/to/pinned-python node tests/t04/sdk-abort.mjs`.
The latter starts disposable local Workers and D1, injects a catalog publication
failure after storage completes, verifies the actual MLflow SDK attempts abort,
and reconciles one available generation. The download presigner test inspects
the requested attachment disposition offline. Neither test uses live R2.

This is partial T04 evidence. Provider-level pin and purge races, hosted R2
and deployed observability remain open. The SDK test uses synthetic storage.

The migration enables external Registry references for S3, Azure Blob and
Hugging Face. Authorized registrations require a source run. Query parameters, including
provider revisions, are rejected because the pinned S3 and Azure clients drop
them during retrieval. A caller-supplied revision embedded in a Hugging Face
path is retained as part of the opaque URI, without claiming it is a verified
immutable revision. References with credentials or unrelated query parameters
are rejected. The server returns the reference for client-side resolution and
never fetches it. Run `node --test tests/t04/external-registry.test.mjs` for
allowed and denied cases.

A private `claimArtifactPurge` primitive requires an explicit `purge` permission
and atomically fences a generation only when it has no source pin or active
reservation. Registration rejects a directory while one of its generations has
a purge claim. Listing, direct downloads and new snapshots treat a purged newest
generation as a tombstone, so an older generation cannot reappear. Existing
version pins still resolve their original generations. Purge claims require the
tombstone-aware migration marker. The `reconcileArtifactPurge` primitive rechecks the permission,
fences the attempt and accepts only a conditional-delete result. A lost reply
retains the claim for retry. Run `node --test tests/t04/purge-recovery.test.mjs`
to exercise deletion, lost-reply recovery, mismatched generation and revocation
using local byte storage.

The live R2 adapter intentionally does not implement conditional purge. R2's
published conditional write support does not list conditional DeleteObject, so
an inspect followed by an unconditional delete cannot exclude replacement of the
key between operations. No public purge endpoint is exposed. A safe provider
adapter or proven writer-fence arrangement, and its hosted qualification, remain
open.

The pinned SDK has no built-in `hf://`, `az://`, or `abfs://` artifact
repository. These references are caller-resolved and carry no stock SDK
compatibility claim. HTTPS references use its generic HTTP repository.
Hugging Face paths therefore need separate client/provider qualification
before making an SDK compatibility claim.

## Joined local SDK profile witness

The SDK abort fixture uses the shared synthetic report for both `model-weights`
and `run-artifacts`. For each profile it injects a publication failure after
storage completion, checks the SDK abort and private reconciliation, then uses
the stock SDK to download and compare the report bytes. It applies the ordered
fresh, lineage and prototype manifests to disposable local D1. Two reconciliation
calls must publish exactly once. Both profiles must preserve one generation,
the intended storage binding and the report digest. Set `CHROME` to the
headless browser binary. The browser uses trusted fixture authentication
and checks scoped hydration, withdrawal before submission, and attachment
download after restoring access. No hosted storage or identity is used.

## Tracking artifact listings

`GET /api/2.0/mlflow/artifacts/list` lists immediate children relative to a run.
`GET /api/2.0/mlflow/logged-models/{model_id}/artifacts/directories` uses
the logged model's source directory as its root. Each page checks the current
experiment read grant and returns at most 100 children. The Core binding
`SEARCH_CURSOR_KEY` signs continuations for the caller, route, resource and
directory. Listings reflect current catalog contents. They issue no storage grants.

The joined fixture parses both responses with MLflow 3.18.0 protobufs.
`tests/t04/tracking-list.mjs` then seeds 101 catalog entries and checks
continuation, tampering, grant withdrawal, denied cross-caller reuse and
suppression of older generations beneath a purge tombstone. These checks
do not qualify hosted storage, public deletion or provider concurrency.

`node --test tests/t04/profile-pin-purge.test.mjs` composes local Gateway, Core, Transfer, Registry and two synthetic storage profiles. For each profile it uploads through the selected binding and exercises pin-before-purge and purge-before-pin through the Registry API and private purge primitive. These are ordered contention cases, not proof of simultaneous transactions or hosted R2 conditional deletion.
