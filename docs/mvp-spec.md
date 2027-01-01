---
status: draft (pre-spike)
updated: 2026-12-26
---

# Doc Vault — MVP Technical Specification

> **Status:** Draft (pre-spike). Architectural decisions below are captured as `proposed` ADRs grounded in primary-source research. Mobile framework selection and the final AI extraction model/provider remain **pending the real-photo benchmark spike** (see [§10 Open Decisions & Benchmark Exit Criteria](#10-open-decisions--benchmark-exit-criteria)).

## 1. Executive Summary & Domain Glossary

**Doc Vault** is a local-first, cross-platform (Android + iOS) personal mobile vault that turns photographed everyday documents (receipts, bills, ID cards, prescriptions, warranties, certificates, letters, and notes) into encrypted, hybrid-searchable records linked to their original Photos.

Canonical vocabulary is locked in [`CONTEXT.md`](../CONTEXT.md) — use these terms consistently across code, schema, and UX:
- **Document** — A distinct real-world paper or card stored in a Vault (1:N with Photos).
- **Photo** — A raw picture captured or imported for a Document (e.g., front/back of an ID).
- **Vault** — A user's private, searchable collection of Documents.
- **Capture** — Taking a new Photo directly inside the app.
- **Import** — Bringing an existing Photo into the Vault from the gallery or share sheet.

### Related Records
- **Proposed ADRs:**
  - [ADR-0001: Copy-on-ingest into no-backup app storage with relative Vault keys](./adr/0001-copy-on-ingest-relative-vault-keys.md)
  - [ADR-0002: Encrypted local SQLite with FTS5, sqlite-vec, and RRF hybrid search](./adr/0002-encrypted-sqlite-fts5-sqlite-vec-local-vault.md)
  - [ADR-0003: Offline-first three-stage extraction pipeline with durable foreground draining](./adr/0003-offline-first-three-stage-extraction-pipeline.md)
  - [ADR-0004: Hardware-backed keys, Class C iOS protection, and portable encrypted export](./adr/0004-hardware-backed-keys-and-device-protection.md)
  - [ADR-0005: Multi-photo Document model with versioned extraction and user-override protection](./adr/0005-multi-photo-document-model-and-versioned-metadata.md)
- **Research Basis:**
  - [`end-to-end-capture-metadata-media-architecture.md`](./research/end-to-end-capture-metadata-media-architecture.md)
  - [`vision-extraction-options.md`](./research/vision-extraction-options.md)
  - [`mobile-and-search-stack.md`](./research/mobile-and-search-stack.md)

---

## 2. Reference Architecture

```mermaid
flowchart TD
    subgraph Ingest["1. Capture & Import"]
        A1["In-App Capture (ML Kit / VisionKit)"]
        A2["Gallery Import (Photo Picker / PHPicker)"]
        A3["Share Sheet (ACTION_SEND / iOS App Group Courier)"]
    end

    subgraph Prep["2. Preprocess & Ingest (On-Device)"]
        B1["EXIF Rotate + Strip GPS Staging"]
        B2["SHA-256 / dHash + Thumbnail Gen"]
        B3["AES-256-GCM Encrypt (96-bit IV + AAD)"]
    end

    subgraph Store["3. App-Private Vault Storage"]
        C1["No-Backup Media Store (media/ + thumbs/ relative keys)"]
        C2["Keystore (StrongBox) / Keychain (Secure Enclave) DEKs"]
        C3["Encrypted SQLite (WAL + FTS5 + sqlite-vec)"]
        C4["Durable Queues (processing_jobs + media_deletions)"]
    end

    subgraph AI["4. Async Extraction Pipeline"]
        D1["Foreground Drain + WorkManager / BGProcessingTask"]
        D2["On-Device OCR (ML Kit v2 / Apple Vision iOS 18+)"]
        D3["Extraction Engine (Paid/ZDR Cloud or On-Device)"]
        D4["Strict JSON Validation + Embedding Gen"]
    end

    subgraph UX["5. Search, Review & Backup"]
        E1["Hybrid Search (RRF: FTS5 + vec0 + SQL Filters)"]
        E2["Memory-Safe Decrypt Viewer + User Override Edit"]
        E3["Portable Backup (.docvault: VACUUM INTO + Argon2id)"]
    end

    A1 --> B1
    A2 --> B1
    A3 --> B1
    B1 --> B2 --> B3 --> C1
    C2 -. "unwraps keys" .-> B3
    C2 -. "PRAGMA key" .-> C3
    B3 -->|"2-phase commit: status='pending'"| C3
    C3 --> C4
    C4 --> D1 --> D2
    D2 -->|"raw_ocr_text"| C3
    D1 --> D3 --> D4 -->|"skip user_overridden=1"| C3
    C3 --> E1 --> E2
    C1 -. "decrypt on demand" .-> E2
    C1 --> E3
    C3 --> E3
```

---

## 3. Stack & Architecture Decisions (Settled vs Pending)

| Layer | Status | Proposed Default | Alternatives / Spike Candidates |
| :--- | :--- | :--- | :--- |
| **Vault Posture** | Proposed (`ADR-0001`, `ADR-0004`) | Local-first encrypted Vault ($0/mo infra) + optional transient paid/ZDR extraction | Cloud sync (Supabase/Firebase/PowerSync) deferred post-MVP |
| **Database & Search** | Proposed (`ADR-0002`) | Encrypted SQLite + `FTS5` + `sqlite-vec` (`vec0`) + RRF | Re-evaluate only if corpus exceeds ~50k docs or latency fails benchmark |
| **Capture / Import** | Proposed | Native ML Kit Document Scanner (Android) + VisionKit (iOS); Photo Picker / `PHPicker`; disk-only Share Extension | Avoid `READ_MEDIA_IMAGES` (Play policy) and Base64 bridge transfers |
| **Mobile Framework** | **Pending decision** | **React Native (Expo Dev Build / CNG)** *or* **Flutter** | RN: `expo-camera` / `expo-share-intent` / `expo-sqlite` (`useSQLCipher`, `withSQLiteVecExtension`). Flutter: `google_mlkit_document_scanner` / `cunning_document_scanner` / `drift` + `SQLite3MultipleCiphers` + `sqlite3_vec`. |
| **AI Extraction Path** | **Pending spike** | Keep extraction behind a single adapter interface | Benchmark: `gemma-4-26b-a4b-it` (OpenRouter ZDR/DeepInfra, ~$0.14–$0.18/1k), `gemini-3.1-flash-lite` (Paid, ~$0.57–$0.71/1k), `gpt-5-nano` (~$0.18–$0.22/1k), Hybrid OCR + text LLM (~$0.13/1k), and optional on-device `LiteRT-LM` Gemma 4 E2B (~2.58 GB). |
| **Embeddings** | **Pending spike** | On-device **EmbeddingGemma** (308M, <200 MB RAM) / **EmbeddingGemma 2** (270M text, ~165 MB) | Cloud fallback: OpenAI `text-embedding-3-small` ($0.01/1k docs) or `gemini-embedding-001` Paid ($0.075/1k docs). |

---

## 4. Capture, Import & Preprocessing Contract

1. **In-App Capture:**
   - **Android:** ML Kit Document Scanner (`play-services-mlkit-document-scanner`, API 21+, **≥1.7 GB RAM**, zero `CAMERA` permission, `SCANNER_MODE_*`, JPEG/PDF). Treat returned URIs (`cache/mlkit_docscan_ui_client/...`) as ephemeral and copy immediately via `ContentResolver.openInputStream`.
   - **iOS:** VisionKit `VNDocumentCameraViewController` (explicitly call `dismiss(animated: true)` in all delegate callbacks; wrap per-page encoding in `autoreleasepool`).
2. **Gallery Import & Share Sheet:**
   - **Android:** System Photo Picker (`PickVisualMedia`, zero storage permissions). Handle `ACTION_SEND` / `ACTION_SEND_MULTIPLE` via `Intent.EXTRA_STREAM` (type-safe API 33+ overload) and copy immediately before temporary `FLAG_GRANT_READ_URI_PERMISSION` expires.
   - **iOS:** `PHPickerViewController` — copy bytes inside `NSItemProvider.loadFileRepresentation`'s completion handler before it returns. Restrict Share Extension types with explicit `NSExtensionActivationRule` keys and treat it strictly as a **disk-only courier** into an App Group `incoming/` directory (**~120 MB memory cap**; never decode full `UIImage` or run OCR/AI in the extension).
3. **Preprocessing Pipeline (on every ingested Photo):**
   - Extract desired archival metadata (e.g., EXIF `DateTimeOriginal`) into SQLite **before** stripping.
   - Bake EXIF `TAG_ORIENTATION` into pixel rows (`ExifInterface` / `ImageIO`) and reset orientation to `NORMAL`.
   - Save archival Photo at **≤2048 px long edge, q80–85 JPEG or WebP** (confirm savings via spike).
   - Generate a **320–480 px long-edge** thumbnail (~15–40 KB) encrypted separately under `thumbs/`.
   - Compute **SHA-256** of canonical plaintext bytes (exact duplicate warning) and a 64-bit **dHash/pHash** (near-duplicate warning; threshold TBD by spike).
   - For outbound cloud calls, build an **ephemeral** resized copy (**1,024–1,536 px long edge, ~1–2 MP**) with **GPS, camera serials, maker notes, and embedded thumbnails stripped**; delete immediately after the request completes.

---

## 5. Local Media Storage & Integrity Protocol

### 5.1 OS Storage Locations & Protection Classes
- **Android:** `Context.getNoBackupFilesDir()` for encrypted media and thumbnails. Add `android:dataExtractionRules="@xml/data_extraction_rules"` excluding `root`, `file`, `database`, `sharedpref`, and `external` under **both** `<cloud-backup>` and `<device-transfer>` (API 31+ requirement; `allowBackup="false"` alone does not guarantee blocking D2D transfers).
- **iOS:** `Library/Application Support/` with `URLResourceValues.isExcludedFromBackup = true` and **`NSFileProtectionCompleteUntilFirstUserAuthentication`** (Class C) so `BGProcessingTask` can read/write while locked. Use `Library/Caches/viewer_tmp/` (Class A) only if a viewer requires a file path, unlinking on unmount and wiping unconditionally on every app launch/background transition.

### 5.2 Media Encryption Envelope
- **Photos ≤10 MB:** Whole-file **AES-256-GCM** envelope: `[version:1B][key_id:2B][nonce:12B][ciphertext][auth_tag:16B]`.
- Strict unique **96-bit (12-byte) IV** per encryption invocation (NIST SP 800-38D).
- Pass **`AAD = vault_key || doc_uuid || photo_uuid`** to prevent swapping encrypted files between Document rows.
- Prefer chunked/streaming AEAD (`base_nonce XOR chunk_index` + final-chunk flag in AAD) if adding large PDFs (>10–20 MB) later.

### 5.3 Two-Phase Write, Tombstone Delete & Orphan Sweep
1. **Ingest:** Write encrypted Photo + thumbnail to `<VAULT_ROOT>/tmp/<uuid>.tmp` → `fsync()` + atomic `rename()` to `media/<doc_uuid>/<photo_uuid>.enc` and `thumbs/<doc_uuid>/<photo_uuid>.thumb.enc` → commit `documents`, `document_photos`, and `processing_jobs` in one `BEGIN IMMEDIATE` transaction. If the DB transaction fails, unlink the renamed files best-effort.
2. **Delete:** In one `BEGIN IMMEDIATE` transaction, insert `vault_key` + `thumb_key` into `media_deletions`, delete matching `documents_vec` row explicitly, and delete the `documents` row (`ON DELETE CASCADE` removes `document_photos`, `extracted_fields`, `processing_jobs`, and fires FTS5 `ad` trigger). Outside the transaction, pop `media_deletions`, unlink files (ignoring `ENOENT`), and delete the tombstone row.
3. **Startup / Idle Orphan Sweep:** Drain remaining `media_deletions`; purge `<VAULT_ROOT>/tmp/` files older than 1 hour; unlink unreferenced files under `media/` and `thumbs/` older than a **5-minute mtime grace period**; flag missing-on-disk `document_photos` rows as `missing_media` (never silently drop).

---

## 6. Local Database Schema & Hybrid Search

### 6.1 Connection Init Sequence (Mandatory on Every Connection)
```sql
PRAGMA key = "x'<64-hex-chars>'";
PRAGMA cipher_page_size = 4096;
-- Verify key immediately: SELECT count(*) FROM sqlite_master;
-- Load statically linked sqlite-vec extension via driver API
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

### 6.2 Reference DDL
```sql
CREATE TABLE documents (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid                TEXT    NOT NULL UNIQUE,
    status              TEXT    NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','processing','ready','needs_review','failed')),
    title               TEXT    NOT NULL DEFAULT '',
    doc_type            TEXT,                                 -- 'receipt'|'bill'|'id_card'|'prescription'|'warranty'|'certificate'|'letter'|'note'
    issuer              TEXT,
    doc_date            TEXT,                                 -- ISO-8601 'YYYY-MM-DD' (nullable)
    amount_minor_units  INTEGER,                              -- Exact cents/paise (never float)
    currency            TEXT,                                 -- ISO-4217 e.g. 'INR','USD'
    raw_ocr_text        TEXT    NOT NULL DEFAULT '',
    user_notes          TEXT    NOT NULL DEFAULT '',
    metadata_json       TEXT    NOT NULL DEFAULT '{}',
    schema_version      INTEGER NOT NULL DEFAULT 1,
    extraction_model_id TEXT,
    prompt_version      TEXT,
    embedding_model_id  TEXT,
    user_verified_at_ms INTEGER,
    created_at_ms       INTEGER NOT NULL,
    updated_at_ms       INTEGER NOT NULL,
    invoice_number      TEXT GENERATED ALWAYS AS (json_extract(metadata_json, '$.invoice_number')) VIRTUAL
);

CREATE INDEX idx_docs_status  ON documents(status);
CREATE INDEX idx_docs_type_dt ON documents(doc_type, doc_date DESC);
CREATE INDEX idx_docs_issuer  ON documents(issuer);
CREATE INDEX idx_docs_invoice ON documents(invoice_number) WHERE invoice_number IS NOT NULL;

CREATE TABLE document_photos (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid                TEXT    NOT NULL UNIQUE,
    document_id         INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_order          INTEGER NOT NULL DEFAULT 0,
    role                TEXT    NOT NULL DEFAULT 'page',      -- 'page'|'front'|'back'|'attachment'
    vault_key           TEXT    NOT NULL UNIQUE,              -- Relative key ONLY
    thumb_key           TEXT    NOT NULL UNIQUE,              -- Relative key ONLY
    mime_type           TEXT    NOT NULL,
    width_px            INTEGER NOT NULL,
    height_px           INTEGER NOT NULL,
    byte_size           INTEGER NOT NULL,                     -- Plaintext length
    sha256              TEXT    NOT NULL,
    perceptual_hash     INTEGER,
    enc_key_version     INTEGER NOT NULL DEFAULT 1,
    enc_nonce           BLOB    NOT NULL,
    source_origin       TEXT    NOT NULL DEFAULT 'capture',   -- 'capture'|'gallery_import'|'share_sheet'
    source_external_uri TEXT,                                 -- Provenance only; never primary link
    captured_at_ms      INTEGER,
    ingested_at_ms      INTEGER NOT NULL,
    UNIQUE(document_id, page_order)
);

CREATE INDEX idx_photos_doc    ON document_photos(document_id, page_order);
CREATE INDEX idx_photos_sha256 ON document_photos(sha256);

CREATE TABLE extracted_fields (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    field_key       TEXT    NOT NULL,
    value_text      TEXT,
    value_num       REAL,
    value_int       INTEGER,
    confidence      REAL,
    source          TEXT    NOT NULL DEFAULT 'ai'
                    CHECK (source IN ('ai','ocr','user')),
    user_overridden INTEGER NOT NULL DEFAULT 0 CHECK (user_overridden IN (0,1)),
    model_id        TEXT,
    updated_at_ms   INTEGER NOT NULL,
    UNIQUE(document_id, field_key)
);

CREATE TABLE processing_jobs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    job_type        TEXT    NOT NULL,                         -- 'preprocess'|'ocr'|'extract_meta'|'embed'|'reextract'
    state           TEXT    NOT NULL DEFAULT 'queued'
                    CHECK (state IN ('queued','running','succeeded','failed_retryable','failed_permanent')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    max_attempts    INTEGER NOT NULL DEFAULT 5,
    next_run_at_ms  INTEGER NOT NULL,
    last_error      TEXT,
    idempotency_key TEXT    NOT NULL UNIQUE,
    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL
);

CREATE INDEX idx_jobs_due ON processing_jobs(state, next_run_at_ms);

CREATE TABLE media_deletions (
    vault_key    TEXT    PRIMARY KEY,
    queued_at_ms INTEGER NOT NULL
);

CREATE VIRTUAL TABLE documents_fts USING fts5(
    title, doc_type, issuer, raw_ocr_text, user_notes, metadata_json,
    content='documents', content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER documents_ai AFTER INSERT ON documents BEGIN
    INSERT INTO documents_fts(rowid, title, doc_type, issuer, raw_ocr_text, user_notes, metadata_json)
    VALUES (new.id, new.title, new.doc_type, new.issuer, new.raw_ocr_text, new.user_notes, new.metadata_json);
END;

CREATE TRIGGER documents_ad AFTER DELETE ON documents BEGIN
    INSERT INTO documents_fts(documents_fts, rowid, title, doc_type, issuer, raw_ocr_text, user_notes, metadata_json)
    VALUES ('delete', old.id, old.title, old.doc_type, old.issuer, old.raw_ocr_text, old.user_notes, old.metadata_json);
END;

CREATE TRIGGER documents_au AFTER UPDATE ON documents BEGIN
    INSERT INTO documents_fts(documents_fts, rowid, title, doc_type, issuer, raw_ocr_text, user_notes, metadata_json)
    VALUES ('delete', old.id, old.title, old.doc_type, old.issuer, old.raw_ocr_text, old.user_notes, old.metadata_json);
    INSERT INTO documents_fts(rowid, title, doc_type, issuer, raw_ocr_text, user_notes, metadata_json)
    VALUES (new.id, new.title, new.doc_type, new.issuer, new.raw_ocr_text, new.user_notes, new.metadata_json);
END;

-- Match dimensions to chosen embedding model (e.g., FLOAT[256] or int8[768])
CREATE VIRTUAL TABLE documents_vec USING vec0(
    document_id INTEGER PRIMARY KEY,
    embedding   FLOAT[256] distance_metric=cosine
);
```

### 6.3 Hybrid Search Contract (RRF)
1. Filter candidate `documents.id` via structured SQL (`doc_type`, `doc_date`, `issuer`, `amount_minor_units`, virtual generated columns like `invoice_number`).
2. Rank keyword hits via `documents_fts MATCH :fts_query` ordered by `bm25(documents_fts)` (`LIMIT 50`).
3. Rank semantic hits via `documents_vec` (`WHERE v.embedding MATCH :query_vec AND k = 50`).
4. Fuse ranks with **RRF:** `COALESCE(1.0 / (60 + r_fts), 0.0) + COALESCE(1.0 / (60 + r_vec), 0.0)` ordered descending (`LIMIT 20`).
5. Run `INSERT INTO documents_fts(documents_fts) VALUES ('integrity-check');` during diagnostics and after backup restore; use `'rebuild'` for recovery.

### 6.4 Re-Indexing & Model Upgrades
- **Embedding upgrade:** Re-run `'embed'` jobs from existing text; build shadow `documents_vec_v2` if vector dimensions change, then swap atomically.
- **Extraction model/prompt upgrade:** Selectively re-extract outdated `prompt_version` rows; **skip** any `extracted_fields` row with `user_overridden = 1` (preserve user edits to `title`/`user_notes` and present changed AI values as suggestions).

---

## 7. AI Extraction Contract & Offline Queue

### 7.1 Structured Output Rules
- **Gemini Interactions API:** Use `response_format: { "type": "text", "mime_type": "application/json", "schema": {...} }`. Set explicit `media_resolution` (`medium` = 560 tok or `high` = 1120 tok) to control token cost. Validate client-side because `minLength`, `maxLength`, `minProperties`, `maxProperties`, `uniqueItems`, and `contains` are ignored during decoding.
- **OpenAI API (`strict: true`):** Set `additionalProperties: false` on every object schema, list **every** property in `required`, and mark optional fields via nullable unions (`["string", "null"]`), never `"nullable": true`.
- **Anti-hallucination guardrails:**
  - Every uncertain field is nullable; instruct the model to return `null` rather than guess.
  - Always return `raw_ocr_text` alongside structured metadata.
  - Express currency as integer `amount_minor_units` + ISO-4217 `currency`.
  - Cap or disable reasoning/thinking tokens on extraction calls to avoid output-token cost spikes.
  - Route Documents to `status='needs_review'` using deterministic heuristics (missing key fields, invalid date/currency format, OCR mismatch) rather than uncalibrated LLM confidence scores.

### 7.2 Three-Stage Pipeline & Retry Semantics
- **Stage 1 (Instant Local Save, offline):** Encrypt & commit Photo + thumbnail + `documents(status='pending')` + `processing_jobs(state='queued')`.
- **Stage 2 (Background Processing):** Foreground queue drain (mandatory whenever app activates + network returns) backed by Android `WorkManager` (`NetworkType.CONNECTED`, exponential backoff, expedited quota fallback) and iOS `BGProcessingTask` (cold-launch safe, Class C files). Delete outbound staging copies immediately.
- **Stage 3 (Human Review & Edit):** User edits set `source='user'`, `user_overridden=1`, `user_verified_at_ms`; FTS5 updates automatically via trigger; enqueue async `'embed'` if searchable text changed.

---

## 8. Privacy, Security & Portable Backup (`.docvault`)

### 8.1 Key Hierarchy & App Lock
- **DEKs:** Random 256-bit `vault_db_key` (passed to SQLCipher as 64-char hex `x'...'`) and `media_dek` (versioned via `enc_key_version`).
- **KEK:** Android Keystore (`setIsStrongBoxBacked(true)` with TEE fallback) / iOS Keychain (`kSecAttrTokenIDSecureEnclave`, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` for background-accessible DEKs or `WhenPasscodeSetThisDeviceOnly` for foreground-only).
- **Biometric Lock:** Android `BiometricPrompt` + `CryptoObject` (cryptographically gated) and `FLAG_SECURE`; iOS `LAContext` + `.biometryCurrentSet` and App Switcher privacy blur overlay on scene deactivation.
- **API Privacy:** Paid/ZDR no-training tiers only — **never** send PII Documents or extracted text to Gemini API Free Tier endpoints.
- **OWASP Alignment:** Targets `MASVS-STORAGE`, `MASVS-CRYPTO` (avoiding `MASWE-0003`/`MASWE-0016`), and `MASVS-PRIVACY` (zero `READ_MEDIA_IMAGES`, EXIF GPS strip, explicit disclosure before off-device inference).

### 8.2 Portable Export Archive (`.docvault`)
Because OS backups are excluded and device keys are `ThisDeviceOnly`, ship a user-controlled encrypted backup format:
1. Snapshot SQLite atomically via **`VACUUM INTO 'snapshot.db'`** (or `sqlcipher_export()` to re-key under the export DEK) — never copy a live WAL file directly.
2. Bundle `manifest.json` (format version, app schema version, counts, KDF algorithm/params, salt, wrapped export DEK, per-file SHA-256 checksums), `vault.db.enc`, and re-encrypted `media/...enc` + `thumbs/...enc`.
3. Derive the wrapping key from user passphrase via **Argon2id** (`m = 19 MiB`, `t = 2`, `p = 1`, 16-byte random salt) or **scrypt** fallback (`N = 2^17`, `r = 8`, `p = 1`).
4. On restore, verify all checksums, rebuild/check `documents_fts` (`integrity-check`), and migrate keys cleanly into the new device's Keystore/Keychain.

---

## 9. Phased MVP Implementation Plan

1. **Phase 1 — Bulletproof Local Vault (Zero Cloud Dependency):**
   - Relative-key encrypted media store + Android `data_extraction_rules.xml` + iOS `isExcludedFromBackup` & Class C protection.
   - Two-phase write, `media_deletions` tombstone queue, and startup orphan sweep.
   - Encrypted SQLite (`WAL`, `foreign_keys = ON`, `busy_timeout`), core DDL (`documents`, `document_photos`, `extracted_fields`, `processing_jobs`, `documents_fts` + triggers).
   - Native Capture scanners + Photo Picker / `PHPicker` + iOS Share Extension courier.
   - Biometric app lock (`BiometricPrompt` + `FLAG_SECURE`; `LAContext` + `.biometryCurrentSet` + switcher blur).
2. **Phase 2 — Search & Extraction Pipeline:**
   - On-device OCR populating `raw_ocr_text` for instant offline FTS5 search.
   - Extraction adapter + paid/ZDR structured extraction with EXIF GPS stripping and strict client-side JSON validation.
   - Foreground queue drain + `WorkManager` + `BGProcessingTask` + review/override UI (`user_overridden = 1`).
   - Add `documents_vec` (`sqlite-vec`) + RRF hybrid search.
3. **Phase 3 — Resilience & Polish:**
   - `.docvault` encrypted export/import archive + restore integrity verification.
   - Near-duplicate pHash warnings + selective non-destructive re-indexing on model/prompt upgrades.

---

## 10. Open Decisions & Benchmark Exit Criteria

Before flipping `ADR-0001`–`0005` from `proposed` to `accepted` and starting Phase 1 implementation, resolve:

1. **Mobile framework lock:** Choose React Native (Expo Dev Build) vs Flutter.
2. **Extraction benchmark spike:** Measure accuracy, latency, Devanagari/Hindi & handwriting failure rates, and cost across candidate models (`gemma-4-26b-a4b-it`, `gemini-3.1-flash-lite`, `gpt-5-nano`, Hybrid OCR + text LLM, optional on-device `LiteRT-LM` Gemma 4 E2B) on a real messy-photo corpus.
3. **Android 16 KB page-size alignment:** Verify `.so` alignment for chosen SQLCipher, `sqlite-vec`, and `LiteRT-LM` binaries.
4. **`sqlite-vec` latency at scale:** Benchmark brute-force KNN + CTE `JOIN` at 10k and 50k rows (`FLOAT[256]` vs `int8[768]`) inside SQLCipher on mid-range phones.
5. **Media & preprocessing tuning:** Measure JPEG vs WebP size savings, dHash/pHash Hamming thresholds, and peak RSS during 10-page Capture, iOS Share Extension (~120 MB cap), and 100-item encrypted thumbnail grid scrolling.
6. **OEM background behavior:** Validate `WorkManager` scheduling/UX messaging on Xiaomi, Samsung, and OnePlus ROMs.

---

## 11. Out of Scope (MVP)

- Automatic background camera-roll scanning and document-vs-non-document classification.
- Conversational Q&A / multi-document RAG across the Vault (e.g., "how much did I spend on groceries last month?").
- Guaranteed accuracy on heavy handwritten notes or prescriptions (spike measures failure rate only).
- Cloud sync, shared vaults, team/business workflows, enterprise KYC, and desktop/web companion apps.
