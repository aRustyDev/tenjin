# Tenjin Worker seams and data flows

Split Tenjin into **two authenticated public Workers, four private Workers, and an optional private Assistant Worker**. Keep **Tracking, Registry, search, and authorization together in Metadata Core**. The strongest reasons to split are the privileges each service needs. Artifact Transfer holds R2 signing keys. Webhook Delivery holds webhook secrets and can send outbound requests. Export can read large volumes of application data. Assistant can send a limited subset of that data to an LLM provider.

The earlier three-Worker design is retained as a historical baseline. This proposal preserves the stock `mlflow==3.18.0` SDK target, one organization with scoped CI identities, and one authoritative D1 database. The internal status board remains an independent follow-on. The linked architecture includes the binding topology and three Diagram Design views. [Current Tenjin specification](../SPEC.md) · [Historical inventory](../seams/index.md) · [Status board design](../status-board.md)

## Companion documents

- [Recommended architecture and binding topology](architecture.md)
- [Merged and individual flowcharts with data ledger](flows.md)
- [Interface and MLflow compatibility catalog](contracts.md)
- [State transitions and recovery](recovery.md)
- [Operating requirements and release evidence](operations.md)
- [Security boundaries and acceptance gates](security.md)
- [Further seam candidates and tradeoffs](further-seams.md)
- [Architecture diagrams](architecture.html)
- [Existing seam inventory](../seams/index.md)

This companion describes the current provisional seven-Worker target, including the optional Assistant. No hosted behavior has been verified.
