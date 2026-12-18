# ADR-0035: The Help Desk and its hosts share no package for the host contracts; each side keeps its own signature code and types, held together by a fixed test vector

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** engineering (agent, ED-015); the owner can reverse it
- **Scope:** repository structure | backend | help desk
- **Amends:** [ADR-0034](./0034-help-desk-own-package.md) (its sentence "What both need (for
  example types of the API between them) goes in a package both depend on", for the host
  contracts)

## Context

ADR-0034 made the Help Desk a product of its own, with CircleSfera as its first customer. The Help
Desk calls each organization's host over HTTP for the host contracts (requester directory, agent
directory, service level, account card, handover, and the notices), signed per organization
(Notion → Decision Register, TD-015 to TD-018).

ADR-0034 said that what both products need goes in a package both depend on. For the host
contracts that would mean `circlesfera-shared` or a new contracts package. But the hosts are not
only CircleSfera: another company that buys the Help Desk implements the same endpoints in its own
code, from the written contract, and can never depend on a package of this repository.

## Decision

For the host contracts, no package is shared between the Help Desk and CircleSfera.

- Each side keeps its own small implementation of the signature and its own types:
  `circlesfera-helpdesk/src/host/` on the calling side, the integration module in
  `circlesfera-backend/` on CircleSfera's side.
- A fixed test vector (secret, timestamp, organization, contract, body and the expected header) is
  asserted on both sides, so the wire format cannot drift without a test failing.
- The written contract, in `circlesfera-helpdesk/README.md` ("Calling the host"), is the
  authority both sides and every other host implement.

## Alternatives considered

- **A package both depend on** (`circlesfera-shared` or a new contracts package), as ADR-0034
  first said: one copy of the types, but a host that is not CircleSfera could not use it, and a
  change to it would move both products and both deploys at once.
- **Types generated from a schema** (OpenAPI or JSON Schema): worth it when the contracts grow or
  more hosts appear; for a handful of small contracts the vector and the written contract are
  enough today.

## Consequences

- Two copies of the signature code and the types, kept in step by the shared vector and the
  written contract.
- CircleSfera is held to the same contract as any other host: it learns nothing about the Help
  Desk beyond what another company would.
- The two products deploy independently; a change to a contract is a change to the written
  contract first, then to each side.

## Implementation anchors

- `circlesfera-helpdesk/src/host/host-signature.ts` and `host-signature.spec.ts` (the vector).
- `circlesfera-helpdesk/README.md`, "Calling the host".
- CircleSfera's side, asserting the same vector: the Help Desk integration module in
  `circlesfera-backend/`, built with step 3 of ADR-0034.

## Revisiting

Revisit when the contracts grow enough that two hand-written copies cost more than generating
them from one schema, or when a host asks for a machine-readable contract.
