---
format: openwarrant/1.0
profile: spec
uuid: 01a2423f-81ad-7273-b838-f7965f1a6686
version: 0.1.0-draft.9
summary: KF Software Architecture Specification, migrated from docs/sas/KF_Software_Architecture_Specification.md.
---
# KF Software Architecture Specification

### OpenHuman Knowledge Fabric: one coherent institutional record, where the database is the authority and every write is an attributable act

| Field | Value |
|---|---|
| Document class | Software Architecture Specification |
| Short name | KF SAS |
| Status | Draft for acceptance |
| Version | `0.1.0-draft.9` |
| Date | 2026-10-07 |
| Enterprise identifier | Unallocated — this file name is not an official Identifier Registry allocation (§94.5) |
| Program name | **OpenHuman Knowledge Fabric** |
| Record name | **Object** |
| Repository name | `openhuman-knowledge-fabric` |
| CLI binary | `kf` |
| Requirement prefix | `KF-SAS-RQ-<NNN>` (§106) |
| Phase prefix | `roadmap://KF-PHASE-<N>` (§98) |
| Licence | Apache-2.0 |
| Domain specification | `OH-DOC-000002-1-R01` — Knowledge Fabric Organizational Graph and Work Control Specification |
| Identifier registry | `OH-DOC-000001-3-R01`, transcribed at `registries/openhuman/` |
| Authority substrate | PostgreSQL 18 |
| Canonical portable representation | RFC 8785 canonical JSON |
| Content address | SHA-256 over exact bytes |
| Document class authority | OpenWarrant WAR SAS §6, §34, §101 |
| Generated artifact rule | the YAML sources under `ontology/` are canonical; everything under `generated/` is compiled and never hand-edited |

> **Normative summary.** The Knowledge Fabric is a records system that refuses writes it cannot
> attribute. Every controlled state change crosses one typed seam, in one transaction, as a
> recorded act with an actor, a role, a reason where one is required, and an entry in an
> append-only audit chain. Visibility, immutability and referential integrity are enforced by
> PostgreSQL constraints and row-level security rather than by application code, so a defect in
> the application cannot widen what a reader may see. One canonical authority owns each fact;
> everything else is a declared projection over it. Identity, once allocated, never changes
> meaning.

---

## Purpose

An organisation's records are usually spread across systems that each believe they are
authoritative. A project tracker, a document store, a finance ledger, a quality system and a
version control repository all hold a version of the same fact, and none of them can say which
version is the record. When somebody asks "what is the state of this work", the answer is
assembled by hand, from several screens, by a person who knows which system to disbelieve.

The Knowledge Fabric exists to make that question answerable from one place without collapsing
the authorities that produce the answer. It holds:

- one coherent, machine-readable view of products, projects, work packages, contractor work
  orders, work execution, artifacts, decisions, configuration changes, requirements, risks,
  tests, acceptance, invoices, payments, controlled documents, people and provenance;
- while keeping project management, engineering configuration, contractor authorization,
  quality management and finance as **separate authorities linked by typed identities**.

The second half is the hard half. A system that unifies records by absorbing them destroys the
authority that made them trustworthy. This one links them and records where each came from.

**KF-SAS-RQ-001.** The Fabric SHALL present one coherent typed graph over records whose
authorities remain distinct, and SHALL record for every record which authority owns it.

## Scope

This specification governs the software: its architecture, invariants, capabilities,
boundaries, interfaces, requirements, non-goals and correctness conditions. It is the contract
for the Knowledge Fabric **program**, and every Warrant written against this program traces to
a requirement identifier in §106.

In scope:

- the authority model — identity, roles, clearance, grants, and the acts that change them;
- the write path — the typed action dispatcher and everything it enforces;
- the storage authority — PostgreSQL schemas, policies, triggers and constraints;
- content — artifacts, versions, documents, atoms, and where their bytes live;
- the corpus and its projections — what a person may see and how a reading is declared;
- institutional acts — identifier allocation, Warrant registration, publication;
- interfaces — HTTP, command line, the schema pack, the preservation export, OIDC;
- operations — the platform contract, host requirements, services, backup and commissioning;
- governance of this document.

Out of scope, and owned elsewhere:

- **the domain model** — which object types exist, what edges connect them, what lifecycle each
  follows. That is `OH-DOC-000002-1-R01`, the Organizational Graph and Work Control
  Specification. This document specifies the software that implements it (§9.1);
- **the identifier registry** — namespaces, grammars, check digits and allocation rules. That is
  `OH-DOC-000001-3-R01`. One transcription of it lives at `registries/openhuman/`, and it is
  one deployment's policy, not part of the product (§9.2);
- **the work primitive** — how a bounded intervention is authorized, executed and resolved.
  That is the OpenWarrant program (§104.1).
