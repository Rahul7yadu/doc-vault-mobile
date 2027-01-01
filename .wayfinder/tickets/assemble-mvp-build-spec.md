---
id: assemble-mvp-build-spec
title: Assemble build-ready MVP product and technical spec
type: grilling
status: open
assignee: ""
blocked_by: [benchmark-gemma-extraction-spike, design-capture-review-and-search-ux]
labels: [wayfinder:grilling]
---

## Question

Synthesize all closed tickets and empirical benchmark numbers into a single build-ready MVP product and technical specification (`docs/mvp-spec.md`) ready to hand off to implementation.

Must include:
- Executive summary & locked domain glossary pointer (`CONTEXT.md`)
- Chosen mobile stack, storage/privacy posture, and architecture diagram
- Document data model, schema contract, and extraction prompt/output spec
- Hybrid search & ranking design (keyword + structured filters + semantic)
- Verified cost, latency, and accuracy numbers from the Gemma 3 spike (including known failure modes & mitigations)
- UX flow summary & security/privacy checklist
- Phased MVP implementation plan and explicit Out-of-scope list

## Draft Progress (pre-spike)

A draft specification and 5 proposed ADRs have been written ahead of closing the spike and UX tickets — keep this ticket `open` until empirical benchmark numbers and final framework/model choices are locked in:

- Draft spec: [`docs/mvp-spec.md`](../../docs/mvp-spec.md) (`status: draft (pre-spike)`)
- Proposed ADRs:
  - [`0001-copy-on-ingest-relative-vault-keys.md`](../../docs/adr/0001-copy-on-ingest-relative-vault-keys.md)
  - [`0002-encrypted-sqlite-fts5-sqlite-vec-local-vault.md`](../../docs/adr/0002-encrypted-sqlite-fts5-sqlite-vec-local-vault.md)
  - [`0003-offline-first-three-stage-extraction-pipeline.md`](../../docs/adr/0003-offline-first-three-stage-extraction-pipeline.md)
  - [`0004-hardware-backed-keys-and-device-protection.md`](../../docs/adr/0004-hardware-backed-keys-and-device-protection.md)
  - [`0005-multi-photo-document-model-and-versioned-metadata.md`](../../docs/adr/0005-multi-photo-document-model-and-versioned-metadata.md)
