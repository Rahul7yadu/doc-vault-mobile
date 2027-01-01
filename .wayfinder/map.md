---
id: map
title: Doc Vault — Wayfinder Map
status: open
labels: [wayfinder:map]
created: 2026-12-21
---

## Destination

A **validated spike and build-ready MVP specification** for a cross-platform personal mobile document vault: a benchmark testing Gemma 3 and cheap vision alternatives on real phone photos (accuracy, latency, cost, regional script, handwriting failure rate) plus a complete product & technical spec (architecture, data model, extraction pipeline, hybrid search design, privacy posture, cost model, and MVP scope) ready to hand off to implementation.

## Notes

- **Domain**: Consumer personal vault turning photographed everyday documents (receipts, bills, IDs, prescriptions, warranties, certificates, letters, notes) into searchable records.
- **Tracker**: Local markdown tracker under [`.wayfinder/`](./) (`tickets/<id>.md`). Claims are recorded by setting `assignee:` in ticket frontmatter. Native blocking isn't available in local markdown, so `blocked_by:` in ticket frontmatter is the canonical dependency edge.
- **Skills every session should consult**: `grilling` and `domain-modeling` (keep [`CONTEXT.md`](../CONTEXT.md) updated inline whenever a domain term crystallizes); `research` for research tickets; `prototype` for prototype tickets.
- **Standing constraints settled during charting**:
  - Ingestion for MVP: in-app **Capture** + manual **Import** (share sheet / gallery picker). Keep extraction ingestion-agnostic.
  - Platform target: cross-platform (Android + iOS).
  - Search MVP: Level 1 (keyword + structured filters) + Level 2 (lightweight semantic search).
  - Document complexity: multi-photo documents, sensitive documents, English + test 1–2 regional scripts in spike.
  - Project posture: exploring viability first — optimize for ultra-low cost per document so the design fits either a free/open utility or a freemium consumer product.
  - Plan, don't build: only the throwaway benchmark spike executes code; the map ends at the validated spike + build-ready spec.

## Decisions so far

<!-- one line per closed ticket, linking to the ticket holding the full resolution -->

- [Survey cheap vision extraction options (Gemma 3 & alternatives)](./tickets/survey-vision-extraction-options.md): Gemma 4 (Apache 2.0) supersedes Gemma 3/3n with structured JSON + ~2.58 GB LiteRT-LM on-device; avoid Gemini API Free Tier (hosts `gemma-4-*` only free, allows training); privacy-safe direct VLM runs ~$0.14–$0.22/1k (`gemma-4-26b-a4b-it` ZDR / `gpt-5-nano`) or ~$0.57–$0.71/1k (`gemini-3.1-flash-lite` paid), hybrid on-device OCR + text LLM ~$0.13/1k; Devanagari supported across Apple Vision iOS 18+, ML Kit v2, PaddleOCR, and Qwen3-VL ([report](../docs/research/vision-extraction-options.md)).
- [Survey mobile frameworks, embedded search, and storage options](./tickets/survey-on-device-llm-and-search-stack.md): Expo (Dev Build) and Flutter both cover capture, share-sheet import, and encrypted SQLite (`FTS5` + `sqlite-vec` + RRF); local-first costs $0/mo vs cloud sync ($25–$74+/mo); EmbeddingGemma (on-device) vs `text-embedding-3-small` ($0.01/1k docs) / `gemini-embedding-001` Paid ($0.075/1k docs); avoid Gemini Free Tier for sensitive docs ([report](../docs/research/mobile-and-search-stack.md)).
- [Survey capture, local media storage, DB-to-media linking, and security](./tickets/survey-end-to-end-capture-media-architecture.md): Copy-on-ingest into OS no-backup storage (`getNoBackupFilesDir()` + `data_extraction_rules.xml` / iOS `Application Support` Class C + `isExcludedFromBackup=true`) using relative Vault keys, AES-256-GCM (96-bit IV + AAD), two-phase writes + `media_deletions` tombstone GC; SQLCipher/FTS5/`vec0` DDL & init sequence; verified Gemini Interactions API & OpenAI `strict: true` schemas; foreground queue drain + `WorkManager`/`BGProcessingTask`; Keystore/Keychain DEKs + `.docvault` export (`VACUUM INTO` + Argon2id/scrypt) aligned to OWASP MASVS ([report](../docs/research/end-to-end-capture-metadata-media-architecture.md)).

## Draft artifacts (pre-spike, proposed)

- [Draft MVP technical spec](../docs/mvp-spec.md) (`status: draft (pre-spike)` — feeds [assemble-mvp-build-spec](./tickets/assemble-mvp-build-spec.md) once spike & UX close)
- Proposed ADRs: [0001 copy-on-ingest & relative Vault keys](../docs/adr/0001-copy-on-ingest-relative-vault-keys.md), [0002 encrypted SQLite + FTS5 + sqlite-vec](../docs/adr/0002-encrypted-sqlite-fts5-sqlite-vec-local-vault.md), [0003 offline 3-stage extraction pipeline](../docs/adr/0003-offline-first-three-stage-extraction-pipeline.md), [0004 hardware-backed keys & portable export](../docs/adr/0004-hardware-backed-keys-and-device-protection.md), [0005 multi-photo Document model & versioned metadata](../docs/adr/0005-multi-photo-document-model-and-versioned-metadata.md)

## Not yet specified

- Final mobile framework choice (Expo Dev Build vs Flutter) and extraction model/provider selection (pending benchmark spike)
- Prompt engineering, JSON schema tuning, and confidence-scoring heuristics (baseline guardrails drafted in `docs/mvp-spec.md`; final tuning depends on spike failure modes)
- Empirical image preprocessing & search benchmarks (JPEG vs WebP savings, dHash/pHash Hamming thresholds, `sqlite-vec` latency at 10k–50k rows, Android 16 KB `.so` alignment, peak RSS on multi-page Capture / Share Extension / thumbnail grid)
- Optional redaction UI and sensitive-document UX details (encryption, app lock, backup exclusion, and `.docvault` export drafted in ADR-0004 / `docs/mvp-spec.md`)
- OEM battery-killer mitigation UX for `WorkManager` deferral (queue/retry architecture drafted in ADR-0003)
- Monetization, rate limiting, and unit-economics guardrails if graduating from viability spike to consumer product

## Out of scope

- Background automatic camera-roll scanning and document-vs-non-document photo classification (beyond MVP; pipeline stays ingestion-agnostic)
- Level 3 conversational Q&A / multi-document RAG across the vault (e.g., "how much did I spend on groceries last month?")
- Guaranteed extraction accuracy on heavy handwritten notes or prescriptions (tested opportunistically in the spike solely to record failure rate)
- Team/business workflows, shared vaults, or enterprise KYC
- Desktop or web companion apps
