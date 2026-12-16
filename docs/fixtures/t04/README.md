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
unimplemented purge operation. The foreign-key assertion proves only catalog
deletion is prevented while a source pin exists. Complete those proofs for T04.

The local profile test adds independently simulated storage bindings and checks
that the signed operation fixes the selected profile. Unrecognized or missing
bindings fail closed. The existing Core reservation path does not yet select,
persist or send profiles, so this does not establish end-to-end bucket routing.
`node --test tests/t04/profile.test.mjs` also exercises a fixture-only validator
for credential-free external references with a caller-provided scheme allowlist.
The Registry still rejects these references and no external request is made.
