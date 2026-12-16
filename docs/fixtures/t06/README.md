# T06 local export preparation

Run `node --test tests/t06/local-workflow.test.mjs`. The deterministic in-memory fixture exercises duplicate admission, recovery after a chunk interruption and a failure before the ready write. It checks immutable object digests, denied downloads, and authorization loss between pages. Fixture state disappears with the process.

This is a local algorithm and interface fixture. It does not implement durable job creation, atomic scheduling, real Workflow checkpoints, R2 storage, browser download streaming, or deployed authorization. Those remain open for T06 and its hosted observability gate. The fixture deliberately returns only metadata from `runExport`; the local download helper buffers bounded synthetic bytes and is not a production streaming implementation. Keep hosted webhooks and live R2 writes disabled. Retire this fixture when the real interfaces and equivalent fault tests supersede it.
