---
status: proposed
---

# Encrypted local SQLite with FTS5, sqlite-vec, and RRF hybrid search

Persist the **Vault** index locally in an encrypted SQLite database (`SQLCipher 4` for React Native, or `SQLite3MultipleCiphers` for Flutter/Drift) combining normalized relational tables, an external-content `FTS5` virtual table (`bm25()`), and `sqlite-vec` (`vec0`) fused via **Reciprocal Rank Fusion (RRF)**. Initialize every connection in strict order (`PRAGMA key = "x'<64-hex>'"` and `cipher_page_size = 4096` → verify read → load `sqlite-vec` → `WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`).

## Considered Options

- **Cloud-first database and search from day one (Supabase/Firebase/PowerSync):** Rejected for MVP. Incurs ongoing storage/egress costs ($25–$74+/mo at 10k docs / 1k users), breaks offline-first privacy guarantees for sensitive IDs/prescriptions, and complicates zero-knowledge encryption if server-side search indexes run.
- **ObjectBox:** Rejected for primary store. Offers native HNSW ANN, but lacks `FTS5` BM25 ranking and has no official React Native binding.
- **WatermelonDB / Isar:** Rejected. WatermelonDB lacks built-in FTS5 and vector search; original Isar maintenance stalled and lacks native vector search/built-in encryption.

## Consequences

- Zero-cost ($0/mo) local infrastructure and full offline search across keyword, structured SQL filters, and lightweight semantic similarity.
- Requires native development builds (Expo Dev Build / CNG prebuild or Flutter native build) — Expo Go cannot run `useSQLCipher`, `withSQLiteVecExtension`, or Share Extensions.
- `sqlite-vec` is pre-v1 (`0.x`), uses exhaustive brute-force KNN (no HNSW), and must be statically compiled on iOS (no runtime `dlopen`). Target quantized/`float[256]` vectors and benchmark latency at 10k–50k rows inside SQLCipher.
- Virtual tables do not auto-sync or cascade: `documents_fts` requires explicit `ai`/`ad`/`au` triggers (plus periodic `integrity-check`), and `documents_vec` rows must be deleted explicitly in the same transaction as parent `documents` deletes.
- Default FTS5 `unicode61` handles Latin and space-delimited scripts (including Hindi/Devanagari); spaceless scripts (CJK, Thai) require `trigram` (3-character minimum for indexed substring lookup).
