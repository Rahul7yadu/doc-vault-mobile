# Doc Vault

Local-first, cross-platform (Android + iOS) personal mobile document vault built with **React Native (Expo SDK 58 Dev Build / CNG)** according to [`CONTEXT.md`](./CONTEXT.md), [`docs/mvp-spec.md`](./docs/mvp-spec.md), and [ADRs 0001–0005](./docs/adr/).

## Architecture Highlights

- **Copy-on-ingest & Relative Vault Keys ([ADR-0001](./docs/adr/0001-copy-on-ingest-relative-vault-keys.md)):**
  - Every **Photo** is copied into app-private no-backup storage using relative Vault keys (`media/<doc_uuid>/<photo_uuid>.enc` and `thumbs/<doc_uuid>/<photo_uuid>.thumb.enc`).
  - Whole-file **AES-256-GCM** envelope (`[version:1B][key_id:2B][nonce:12B][ciphertext][auth_tag:16B]`) with `AAD = docvault:v1|<vault_key>|<doc_uuid>|<photo_uuid>`.
  - Two-phase writes (`.tmp` → atomic rename → DB commit), `media_deletions` tombstone delete queue, and startup orphan sweep (1h stale `tmp/`, 5m mtime grace window, `missing_media` flagging).
- **Encrypted Local SQLite + FTS5 + `sqlite-vec` ([ADR-0002](./docs/adr/0002-encrypted-sqlite-fts5-sqlite-vec-local-vault.md)):**
  - `expo-sqlite` configured with `useSQLCipher: true`, `enableFTS: true`, and `withSQLiteVecExtension: true`.
  - Mandatory connection init order: `PRAGMA key = "x'<64-hex>'"` → `cipher_page_size = 4096` → verify read → load `sqlite-vec` → `WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`.
  - External-content `FTS5` (`unicode61 remove_diacritics 2`, supporting Latin + Devanagari/Hindi) maintained by `ai`/`ad`/`au` triggers + `integrity-check` / `rebuild`.
  - Hybrid **Reciprocal Rank Fusion (RRF)** search combining structured SQL filters, BM25, and `vec0` cosine k-NN.
- **Offline-First Three-Stage Extraction Pipeline ([ADR-0003](./docs/adr/0003-offline-first-three-stage-extraction-pipeline.md)):**
  - Stage 1 saves encrypted Photos + `documents(status='pending')` + `processing_jobs` offline immediately.
  - Stage 2 drains jobs in the **foreground** on app activation/refresh plus opportunistic `expo-background-task` (`WorkManager` / `BGProcessingTask`).
  - Multi-provider adapters:
    - **Default:** `gemma-4-26b-a4b-it` via OpenRouter ZDR (`provider.zdr: true`, reasoning disabled) / DeepInfra.
    - **Gemini 3.1 Flash-Lite (Paid):** Interactions API (`Api-Revision: 2026-05-20`, `response_format`, `media_resolution`). **Gemini Free Tier & `gemma-4-*` on `ai.google.dev` are hard-blocked.**
    - **OpenAI `gpt-5-nano`:** `strict: true` JSON Schema (`additionalProperties: false`, every key in `required`, nullable via union).
    - **Local OCR Only:** 100% offline fallback.
  - Strict client-side Zod validation & deterministic `needs_review` heuristics.
- **Hardware-Backed Keys, Device Protection & `.docvault` Export ([ADR-0004](./docs/adr/0004-hardware-backed-keys-and-device-protection.md)):**
  - Random 256-bit DEKs in `expo-secure-store` (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`).
  - Custom Expo Config Plugin [`plugins/withVaultPrivacy.js`](./plugins/withVaultPrivacy.js) adds Android `data_extraction_rules.xml` (`allowBackup="false"`, excluding both `<cloud-backup>` and `<device-transfer>`) and iOS Class C (`NSFileProtectionCompleteUntilFirstUserAuthentication`).
  - Android `FLAG_SECURE` (`expo-screen-capture`), iOS App Switcher blur overlay, and biometric app lock (`expo-local-authentication`).
  - Portable `.docvault` backup archive using SQLite `VACUUM INTO`, **OWASP Argon2id** (`m=19 MiB, t=2, p=1`), per-file SHA-256 checksums, re-encryption onto the target device's DEK, and FTS5 `integrity-check` on restore.
- **Multi-Photo Document Model & User-Override Protection ([ADR-0005](./docs/adr/0005-multi-photo-document-model-and-versioned-metadata.md)):**
  - `Document (1) : Photo (N)` with `page_order` and `role` (`front`/`back`/`page`/`attachment`).
  - Exact integer minor-unit currency (`amount_minor_units` + ISO-4217 `currency`).
  - Re-extraction skips `extracted_fields` where `user_overridden = 1` and surfaces AI differences as non-destructive suggestions.

## Commands

```bash
# Type-check entire project (app, src, tests)
npm run typecheck

# Run automated unit & integration tests (Node 24 + built-in node:sqlite)
npm test

# Generate native Android / iOS projects (Dev Build required — Expo Go is NOT supported)
npx expo prebuild

# Build & run locally
npx expo run:android
npx expo run:ios
```

## Notes & Remaining Hardware Benchmarks

Because this app uses SQLCipher, `sqlite-vec`, native document scanners (ML Kit / VisionKit), and Share Extensions, **Expo Development Builds (`npx expo prebuild`)** are required — Expo Go cannot load these modules.

Open device-level benchmarks flagged in [`docs/mvp-spec.md`](./docs/mvp-spec.md#10-open-decisions--benchmark-exit-criteria) should still be verified on physical mid-range Android/iOS hardware before production rollout:
1. Real-photo extraction benchmark spike (Gemma 4 vs Gemini 3.1 Flash-Lite vs GPT-5 Nano, incl. Devanagari/Hindi & handwriting failure rates).
2. Android 16 KB `.so` page-size alignment for SQLCipher and `sqlite-vec`.
3. `sqlite-vec` query latency at 10k–50k rows inside SQLCipher.
4. Perceptual dHash Hamming threshold tuning and Share Extension / thumbnail grid peak RSS profiling.
5. OEM `WorkManager` deferral behavior (Xiaomi, Samsung, OnePlus).
