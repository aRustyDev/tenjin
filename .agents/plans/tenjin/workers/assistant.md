# Assistant Worker

**Exposure** · Optional private service entrypoint, disabled by default.

Use an approved provider connection and a deployment-managed credential. Admit requests against a SQLite Durable Object scoped to the organization and UTC day. Count a provider failure once admitted. Use Core.AssistantRead for allowlisted Registry and Experiments projections, enforcing the requesting user's current permissions on every tool call.

Prompts, provider responses and tool results are transient in Tenjin. Keep provider credentials, prompt contents and tool data out of logs and Workflow or Queue state. Tools do not mutate data, fetch arbitrary URLs or read artifact bytes. Provider retention and data processing require review before enabling a connection.

Healthy when request handling responds. Ready when enabled provider configuration, Core authorization and quota DO are available. Deny admission when quota is exhausted or unavailable.

Scope the request receipt to the actor, org, request ID and original UTC day. A retry across midnight consults the original window. Only a new admission may start provider work. A repeated or uncertain dispatch returns the existing status and consumes no additional quota. A timeout may leave an unknown outcome. Persist the charge and redacted status only. The original live execution may serve authorized tool reads, with a fresh Core check for each. Qualify disabled mode without a provider connection, and exercise quota, tooling and provider failures only when enabled.

[Interface catalog](../worker-seams/contracts.md) · [State transitions](../worker-seams/recovery.md) · [Operating signals and gates](../worker-seams/operations.md)

[Flow F10](../worker-seams/flows.md) · [Binding inventory](../worker-seams/architecture.md)

## Phase specifications

[PoC](../phase/00-poc/workers/assistant.md) · [Prototype](../phase/01-prototype/workers/assistant.md) · [MVP](../phase/02-mvp/workers/assistant.md) · [Production](../phase/03-production/workers/assistant.md)
