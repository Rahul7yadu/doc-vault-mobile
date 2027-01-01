---
status: proposed
---

# Ephemeral centroid-based Document Groups from existing text embeddings

Compute **Groups** on the fly in memory from existing per-**Document** text/metadata embeddings (`documents_vec` / `documents_vec_fallback`) using deterministic centroid-based cosine clustering in pure TypeScript, scoped to a single `embedding_model_id`. Groups are non-overlapping (minimum size 2), auto-labeled locally from member metadata (`issuer`, `doc_type`, then shared keywords/tags), and exposed as a dedicated 4th bottom tab (`Groups`) without adding SQLite tables or LLM calls. Singletons and unembedded Documents appear under a collapsed **Ungrouped** section.

## Considered Options

- **Pixel-level visual image embeddings on Photos:** Rejected for v1. Requires bundling and running a vision embedding model on-device, whereas the Vault already stores text/metadata embeddings per Document (`title`, `doc_type`, `issuer`, `doc_date`, `user_notes`, summary, tags, and `raw_ocr_text`). Visual near-duplicate detection remains separate via `perceptual_hash`.
- **Persisted `document_groups` tables in SQLite:** Rejected for v1. Because Groups are automatic and read-only (no manual renaming, pinning, or moving), computing them in memory avoids schema migrations and stale group assignments when Documents are edited or deleted.
- **k-means or single-linkage clustering:** Rejected. k-means requires guessing `k` up front and forces unrelated Documents into buckets; single-linkage suffers from chaining drift (`A~B~C~D`). Centroid-based cosine clustering avoids both while keeping runtime negligible for personal Vault sizes.
- **LLM-generated Group titles:** Rejected. Breaks offline-first behavior and introduces API cost just to browse the Vault.

## Consequences

- Zero schema migrations, zero extra native dependencies, $0/mo cost, and 100% offline browsing.
- Clustering works identically whether native `sqlite-vec` (`vec0`) or `documents_vec_fallback` is active.
- Documents embedded with a different `embedding_model_id` than the active/dominant model are excluded from clustering (with a subtle UI notice) so vectors from incompatible spaces are never compared.
- If a future version introduces user-editable Group names/pins or needs to scale smoothly past several thousand Documents, Groups can graduate to persisted tables.
