# API Worker specification moved

The former public API Worker has been decomposed into [MLflow Gateway](gateway.md), [Metadata Core](core.md) and [Artifact Transfer](artifact-transfer.md). The Gateway owns the public compatibility surface, Core is the sole D1 authority, and Artifact Transfer owns managed object transfer and signing.

Webhook administration and synchronous tests route to [Webhook Delivery](webhook-delivery.md). [Architecture and bindings](../worker-seams/architecture.md) · [Operation flows](../worker-seams/flows.md)
