---
id: survey-on-device-llm-and-search-stack
title: Survey mobile frameworks, embedded search, and storage options
type: research
status: closed
assignee: "research-subagent-stack"
blocked_by: []
labels: [wayfinder:research]
---

## Question

What are the mature, well-supported options (as of late 2026) for building a cross-platform (Android + iOS) personal document vault with fast hybrid search (keyword FTS + structured filters + lightweight semantic search) and encrypted photo storage?

Investigate from primary/official documentation:
1. **Cross-platform mobile frameworks**: React Native (Expo) vs Flutter — specifically camera capture / document scanner libraries, OS share-sheet **import** (Android `ACTION_SEND` + iOS Share Extension), background processing, and local file encryption.
2. **Embedded search & local database**: SQLite FTS5, `sqlite-vec` (or other mobile vector extensions), ObjectBox / Isar / WatermelonDB / Drift / OP-SQLite — support for combining BM25/FTS5 keyword search, structured SQL filters, and cosine/vector search on mobile without bloating binary size.
3. **Lightweight embedding generation**: On-device embedding models runnable on Android & iOS (e.g., EmbeddingGemma, LiteRT / MediaPipe text embedder, ONNX Runtime Mobile with MiniLM/BGE-small) vs ultra-cheap cloud embedding APIs (e.g., Gemini embedding / OpenAI text-embedding-3-small) — dimensions, model size, multilingual support, latency, and cost per 1,000 documents.
4. **Cloud-sync alternatives** (for comparison in the privacy/storage decision): lightweight BaaS/sync stacks (Supabase Postgres + pgvector + Storage, Firebase/Firestore, PowerSync, Turso/libSQL) — pricing at 10k docs / 1k users, encryption considerations.

Save findings to `docs/research/mobile-and-search-stack.md` and cite every claim to its primary source.

## Resolution

Completed in [`docs/research/mobile-and-search-stack.md`](../../docs/research/mobile-and-search-stack.md).

**Summary:**
- Both **Expo (Dev Build / CNG)** and **Flutter** cover camera scanning, OS share-sheet import, background processing, and encrypted SQLite (`FTS5` + `sqlite-vec` + RRF). Native builds are mandatory (Expo Go cannot load `useSQLCipher`, `withSQLiteVecExtension`, or `expo-share-intent`); Flutter recommends `SQLite3MultipleCiphers` over legacy `sqlcipher_flutter_libs`, and `Isar` is stalled/community-forked.
- **SQLite (`FTS5` + `sqlite-vec` + RRF)** fits 10k documents comfortably (~14.6 MB `float32` at 384-dim, ~7.3 MB `int8`, ~0.92 MB binary). Key caveats: `sqlite-vec` is pre-v1 brute-force KNN only, iOS bans runtime `dlopen` (bundle statically), and spaceless scripts require `trigram`.
- **Embeddings:** On-device **EmbeddingGemma (308M)** (~160–230 MB quantized, 100+ languages) / **EmbeddingGemma 2** (~165–485 MB) / `multilingual-e5-small` INT8 (~113 MB) vs cloud pennies per 1k docs (OpenAI `text-embedding-3-small` $0.01, `gemini-embedding-001` Paid $0.075 Std / $0.0375 Batch). **Gemini Free Tier uses inputs to improve Google products** — do not send sensitive documents there.
- **Storage:** Local-first keeps recurring backend infra at **$0/mo** with true device-only privacy. Cloud sync at 10k docs / 1k users (~10 GB) hits free-tier storage limits (Supabase Pro $25/mo, Firebase Blaze PAYG, PowerSync Pro ~$74/mo w/ Supabase, Turso DB-only + separate blob store).
