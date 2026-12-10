# Jobs Worker specification moved

The former Jobs responsibilities are assigned to scoped Workers. [Metadata Core](core.md) relays its transactional outbox. [Webhook Delivery](webhook-delivery.md) consumes the delivery Queue and DLQ. [Artifact Transfer](artifact-transfer.md) hosts upload reconciliation. [Export](export.md) hosts the export Workflow. The optional [Assistant](assistant.md) owns its request quota DO.

[Architecture and bindings](../worker-seams/architecture.md) · [Operation flows](../worker-seams/flows.md)
