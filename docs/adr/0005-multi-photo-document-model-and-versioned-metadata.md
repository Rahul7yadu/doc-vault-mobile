---
status: proposed
---

# Multi-photo Document model with versioned extraction and user-override protection

Model **`Document (1) : Photo (N)`** via `documents` and `document_photos` (`page_order`, `role`) from day one, store money strictly in integer minor units (`amount_minor_units` + ISO-4217 `currency`), retain `raw_ocr_text` alongside structured `metadata_json`, track per-field provenance in `extracted_fields` (`user_overridden`), and stamp versioning columns (`schema_version`, `extraction_model_id`, `prompt_version`, `embedding_model_id`) on every `documents` row.

## Considered Options

- **1:1 Photo-to-Document schema:** Rejected. Real-world documents (front/back of ID cards, multi-page bills, multi-sheet prescriptions) require grouping multiple **Photos** into one searchable **Document** (`CONTEXT.md`).
- **Floating-point amounts or single mutable JSON blob:** Rejected. IEEE 754 floats introduce rounding errors in currency totals, and overwriting a single JSON blob on model/prompt upgrades silently clobbers user corrections.
- **Discard raw OCR text after JSON extraction:** Rejected. Structured extraction inevitably misses rare terms (medicine names, serial numbers, handwritten codes); retaining `raw_ocr_text` keeps them discoverable via `FTS5`.

## Consequences

- Re-running extraction after upgrading a model or prompt selectively targets outdated `prompt_version`/`extraction_model_id` rows and **never overwrites** `extracted_fields` rows where `user_overridden = 1` (surfacing new AI values as review suggestions instead).
- Upgrading the embedding model only needs to re-embed stored text (building a shadow `documents_vec_v2` table if dimensions change, then swapping atomically) — zero Photo re-uploads required.
- All uncertain AI-extracted fields must be nullable rather than guessed; missing/invalid key fields route the Document to `status='needs_review'` instead of treating uncalibrated LLM confidence scores as truth.
