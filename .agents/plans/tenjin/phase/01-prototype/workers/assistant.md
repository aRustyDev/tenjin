# Prototype · Assistant Worker

Status: proposed. Optional private service with quota DO, disabled by default.

## Capability

If this branch is developed, use provider stub, authorized read projections and org/day quota admission.

## Dependencies and interfaces

Conditional T07 requires T02 Core.AssistantRead, DAILY_ORG_QUOTA and isolated provider stub.

## Exit evidence

T07 verifies one original-window charge/dispatch after timeout across midnight and denies revoked tool reads. Record candidate revision, SDK version where relevant, environment, fixture identity, expected and observed effects, and unresolved differences. Owner and numeric objectives remain open until established.

## Temporary components and retirement

Retire provider stub and test quota data after evidence capture; never promote stub credentials to pilot.

[Phase specification](../spec.md) · [Phase tasks](../tasks.md) · [Worker target](../../../workers/assistant.md) · [Interface catalog](../../../worker-seams/contracts.md) · [Recovery and operating evidence](../../../worker-seams/recovery.md)
