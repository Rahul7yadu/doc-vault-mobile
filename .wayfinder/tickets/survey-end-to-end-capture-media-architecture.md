---
id: survey-end-to-end-capture-media-architecture
title: Survey capture, local media storage, DB-to-media linking, and security
type: research
status: closed
assignee: "research-subagent-architecture"
blocked_by: []
labels: [wayfinder:research]
---

## Question

What are the primary-source engineering patterns and platform constraints for the full end-to-end mobile flow — **Capture**/**Import** → preprocessing → encrypted local **Photo** storage & DB-to-media linking → SQLite/FTS5/`sqlite-vec` wiring → structured-output offline extraction queue → hardware-backed keys & portable encrypted backup?

Save findings to `docs/research/end-to-end-capture-metadata-media-architecture.md` and cite every claim to its primary source (without duplicating `vision-extraction-options.md` or `mobile-and-search-stack.md`).

## Resolution

Completed in [`docs/research/end-to-end-capture-metadata-media-architecture.md`](../../docs/research/end-to-end-capture-metadata-media-architecture.md).

**Summary:**
- **Capture & Import:** Native scanners (Android ML Kit Document Scanner: on-device, zero `CAMERA` permission, API 21+, ≥1.7 GB RAM, temporary cache URIs; iOS VisionKit `VNDocumentCameraViewController`: explicit dismiss + `autoreleasepool`). Use Android Photo Picker (avoids `READ_MEDIA_IMAGES` Play policy rejection; persistable grants cap at 5,000) and iOS `PHPickerViewController` (copy inside `loadFileRepresentation` handler). Treat iOS Share Extension strictly as a disk-only App Group courier (~120 MB memory cap).
- **Local Media Storage & Linking:** Copy-on-ingest is mandatory (`content://`, ML Kit cache URIs, and `PHAsset.localIdentifier` all break). Store **relative Vault keys** (`media/<doc_uuid>/<photo_uuid>.enc`) — never absolute paths — under Android `getNoBackupFilesDir()` (+ `data_extraction_rules.xml` excluding `<cloud-backup>` and `<device-transfer>`) and iOS `Library/Application Support/` (`isExcludedFromBackup = true`, `NSFileProtectionCompleteUntilFirstUserAuthentication` so `BGProcessingTask` runs locked). Whole-file AES-256-GCM (unique 96-bit IV + AAD) + two-phase write (`.tmp` → fsync/rename → DB commit) + `media_deletions` tombstone queue + startup orphan sweep.
- **SQLite, FTS5 & `sqlite-vec`:** Strict init order (`PRAGMA key = "x'<64-hex>'"`, `cipher_page_size = 4096` → verify read → load `sqlite-vec` → `WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`). External-content `FTS5` requires `ai`/`ad`/`au` triggers (+ `integrity-check`), and `vec0` rows must be deleted explicitly on parent delete. Full normalized DDL provided with `documents`, `document_photos`, `extracted_fields` (`user_overridden`), `processing_jobs`, and `media_deletions`.
- **Structured Outputs & Offline Queue:** Verified Gemini Interactions API (`response_format` JSON Schema; client-side validation required for ignored constraints like `minLength`/`maxProperties`/`uniqueItems`; `media_resolution` `280/560/1120/2240` tok) and OpenAI `strict: true` (`additionalProperties: false`, every key in `required`, nullable via `["string", "null"]`). Foreground queue drain is mandatory alongside Android `WorkManager` and iOS `BGProcessingTask`.
- **Security & Export:** Hardware-backed DEK/KEK (Android Keystore/StrongBox + `BiometricPrompt`/`CryptoObject` + `FLAG_SECURE`; iOS Keychain/Secure Enclave + `LAContext`/`.biometryCurrentSet` + switcher blur; no global iOS `FLAG_SECURE` equivalent). Portable `.docvault` export archive via `VACUUM INTO` / `sqlcipher_export()` + re-encrypted media + `manifest.json` using OWASP **Argon2id** (`m=19 MiB, t=2, p=1`) or **scrypt** (`N=2^17, r=8, p=1`). Aligned to OWASP `MASVS-STORAGE`, `MASVS-CRYPTO`, and `MASVS-PRIVACY`.

**Open device benchmarks flagged:** Android 16 KB `.so` alignment, `sqlite-vec` latency at 10k/50k rows inside SQLCipher, Devanagari/handwriting accuracy, dHash/pHash Hamming thresholds, peak RSS during Capture / Share Extension / thumbnail grid scrolling, and OEM `WorkManager` behavior.
