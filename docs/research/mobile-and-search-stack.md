# Mobile Framework, Embedded Search, Embedding, and Cloud-Sync Stack Survey

**Research date:** 2026-12-20
**Ticket:** [`survey-on-device-llm-and-search-stack`](../../.wayfinder/tickets/survey-on-device-llm-and-search-stack.md)
**Scope:** Cross-platform (Android + iOS) personal document vault with fast hybrid search (FTS + structured SQL filters + lightweight semantic search), share-sheet/camera ingestion, encrypted photo storage, and ultra-low unit cost.

> **Source discipline:** Claims below are drawn from official docs, package registries, model cards, and pricing pages checked on 2026-12-20. Where first-party numbers were not directly verifiable (for example, exact per-ABI binary size deltas, mobile CPU latency for specific ONNX models, or OpenAI Batch API pricing), they are explicitly marked **unknown** rather than estimated.

---

## Executive Summary

- **Mobile framework parity is high; Expo (React Native) has the smoother first-party SQLite/encryption/document-scanner story, while Flutter has stronger native HNSW (`ObjectBox`) and Dart-first `Drift` + `SQLite3MultipleCiphers` ergonomics.** Neither framework works inside a zero-native-code sandbox for this app: Expo Go cannot run `useSQLCipher`, `withSQLiteVecExtension`, or `expo-share-intent` (you must use Expo Development Builds / CNG prebuilds).
- **For embedded hybrid search at personal-vault scale (1k–50k docs), SQLite (`FTS5` + `sqlite-vec` + structured tables) is the smallest, simplest default** — zero external C++ deps for `sqlite-vec`, native `rowid` joins for Reciprocal Rank Fusion (RRF), and **~15–29 MB** for 10k `float32` vectors (or **~0.9–7.3 MB** quantized). Main caveat: `sqlite-vec` is pre-v1, brute-force KNN only (no HNSW), and cannot be dynamically loaded via `dlopen` on iOS (must be statically compiled).
- **Non-Latin script search caveat:** SQLite FTS5's default `unicode61` tokenizer breaks on spaceless scripts (e.g., Chinese, Japanese, Thai). Regional scripts with spaces (e.g., Hindi/Devanagari) generally work with `unicode61`, while spaceless scripts require `trigram` (with 3-character substring caveats).
- **Embeddings:** On-device models eliminate per-doc API cost and keep vault text off third-party servers, with **EmbeddingGemma (308M, <200 MB RAM quantized, 100+ languages, MRL 768→128)** and **EmbeddingGemma 2 (270M text-only ~165 MB LiteRT-LM up to 740M multimodal ~485 MB, 8K context)** leading open edge options. For ultra-cheap cloud embeddings, **OpenAI `text-embedding-3-small`** costs **$0.01 per 1,000 docs** (at 500 tokens/doc) vs **$0.075** (`gemini-embedding-001` Standard) or **$0.0375** (Batch). **Warning:** Gemini API **Free Tier** explicitly permits using inputs to improve Google products; paid tier does not.
- **Cloud-sync posture:** If MVP stays local-first with encrypted files + SQLite, cloud infra cost is **$0**. If adding sync for **10k docs / 1k users**, **Supabase Free** (500 MB DB, 1 GB Storage) runs out of photo storage quickly (~10k photos × 1 MB = 10 GB), pushing you to **Supabase Pro ($25/mo, 100 GB Storage)**; **Firebase Blaze** is pay-as-you-go; **PowerSync Pro** starts at **$49/mo** on top of Postgres; **Turso** offers SQLite-native embedded replicas + native AEAD encryption (`AEGIS-256`/`AES-GCM`), though BYOK is gated to Pro (~$416.58–$499/mo). None of Supabase/Firebase/PowerSync offer zero-knowledge E2EE out of the box if server-side search/indexing is used.

---

## 1. Cross-Platform Mobile Frameworks: React Native (Expo) vs Flutter

Both ecosystems require native builds (Xcode + Android Studio / EAS) once you add custom SQLite flags, Share Extensions, or encrypted database engines.

| Capability | React Native (Expo, Dev Build / CNG) | Flutter | Key Caveat / Source |
| :--- | :--- | :--- | :--- |
| **Document scanner / camera** | Core **`expo-camera`** (`scanDocumentAsync`, wraps iOS VisionKit + Android ML Kit); or `react-native-document-scanner-plugin` (VisionKit + ML Kit) | **`google_mlkit_document_scanner`** (ML Kit flow) or **`cunning_document_scanner`** (Android + iOS edge detect/crop) | ML Kit / VisionKit avoid bundling heavy custom CV models. Sources: [Expo Camera docs](https://docs.expo.dev/versions/latest/sdk/camera/#scandocumentasyncoptions), [Google ML Kit Doc Scanner](https://developers.google.com/ml-kit/vision/document-scanner), [`react-native-document-scanner-plugin`](https://www.npmjs.com/package/react-native-document-scanner-plugin), [`cunning_document_scanner`](https://pub.dev/packages/cunning_document_scanner), [`google_mlkit_document_scanner`](https://pub.dev/packages/google_mlkit_document_scanner) |
| **OS Share-Sheet import** (`ACTION_SEND` + iOS Share Extension) | **`expo-share-intent`** (config plugin automates Android intent filters + iOS Share Extension target & `NSExtensionActivationRules`; replaces legacy `react-native-receive-sharing-intent`) | **`receive_sharing_intent`** or **`share_handler`** / `better_share_handler` (manual Android `AndroidManifest.xml` `singleTask` + intent-filter and Xcode Share Extension + App Group setup) | iOS always runs Share Extensions in a separate process that writes into an App Group container and opens the host app via URL scheme. Sources: [`expo-share-intent`](https://github.com/achorein/expo-share-intent), [npm](https://www.npmjs.com/package/expo-share-intent), [`receive_sharing_intent`](https://pub.dev/packages/receive_sharing_intent), [`share_handler`](https://pub.dev/packages/share_handler), [Android sharing intents](https://developer.android.com/training/sharing/receive) |
| **Background processing** | **`expo-background-task`** (uses Android `WorkManager` + iOS `BGTaskScheduler`). **`expo-background-fetch` is deprecated.** | **`workmanager`** (`workmanager_android` via `WorkManager`, `workmanager_apple` via `BGTaskScheduler` / Background Fetch; runs in headless Dart isolate) | Both platforms are subject to aggressive OS deferral on iOS (`BGTaskScheduler` gives no exact-time guarantees). Sources: [`expo-background-task`](https://docs.expo.dev/), [`workmanager`](https://pub.dev/packages/workmanager) |
| **Key storage (hardware-backed)** | **`expo-secure-store`** (Android Keystore + iOS Keychain; optional `requireAuthentication` biometric guard; note historical iOS ~2048-byte limit for values — store only keys, not blobs) | **`flutter_secure_storage`** (Android Keystore / EncryptedSharedPreferences + iOS Keychain) | Store only master keys/DEKs in Keystore/Keychain; encrypt database and photo blobs separately. Sources: [Expo SecureStore](https://docs.expo.dev/), [`flutter_secure_storage`](https://pub.dev/packages/flutter_secure_storage) |
| **Local file encryption (AES-GCM photos)** | **`expo-crypto`** (`AESEncryptionKey`, `aesEncryptAsync` / `aesDecryptAsync`, Base64-oriented API) or **`react-native-quick-crypto`** (C++/JSI Node `crypto` parity + Nitro Modules; watch Android duplicate `libcrypto.so` collisions via `pickFirst`) | **`cryptography`** (pure Dart / platform-accelerated AES-256-GCM with `SecretBox` nonce+ciphertext+MAC concatenation) | Avoid decrypting full plaintext photos permanently to disk; if writing temp decrypted files for `<Image>`, write to cache dir and purge promptly. `expo-crypto` Base64 round-trips increase peak memory on large multi-MB photos vs native stream chunking. Sources: [Expo Crypto](https://docs.expo.dev/), [`react-native-quick-crypto`](https://margelo.github.io/react-native-quick-crypto/), [`cryptography`](https://pub.dev/packages/cryptography) |
| **Encrypted SQLite** | **`expo-sqlite`** config plugin (`useSQLCipher: true`) or **`op-sqlite`** (`"sqlcipher": true` in `package.json`) | **`drift`** + `package:sqlite3` with **`SQLite3MultipleCiphers`** (`source: sqlite3mc` build hook, recommended in Drift 2.32+ over legacy `sqlcipher_flutter_libs`) | In `expo-sqlite`, `useSQLCipher` pulls native OpenSSL/SQLCipher binaries on Android (check Expo SDK compatibility for Android 16 KB page-size alignment). Sources: [Expo SQLite](https://docs.expo.dev/), [OP-SQLite](https://op-engineering.github.io/op-sqlite/), [Drift encryption](https://drift.simonbinder.eu/) |

---

## 2. Embedded Search & Local Database Options

Hybrid search for a personal document vault combines:
1. **Exact/prefix keyword search** (BM25 via FTS5)
2. **Structured SQL filters** (document type, merchant, date range, amount, tags)
3. **Lightweight semantic search** (cosine / L2 / Hamming k-NN on embeddings)

### Database & Search Engine Comparison

| Option | Ecosystem | FTS5 / Keyword | Vector Search | Encryption | Binary Size Impact | Maintenance & Caveats |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`expo-sqlite`** + `FTS5` + `sqlite-vec` | React Native (Expo) | Yes (`enableFTS: true`, default `true`) | Yes (`withSQLiteVecExtension: true`, bundled native extension loaded via `loadExtensionAsync`) | Yes (`useSQLCipher: true`) | Exact per-ABI APK/IPA delta: **unknown** (SQLCipher adds OpenSSL/SQLCipher; `sqlite-vec` itself is pure C, ~few hundred KB–<1–2 MB) | Requires CNG prebuild / Dev Build (no Expo Go). Must execute `PRAGMA key` immediately after open, before loading `sqlite-vec` or querying. Source: [Expo SQLite docs](https://docs.expo.dev/) |
| **`op-sqlite`** + `FTS5` + `sqlite-vec` | React Native | Yes (`"fts5": true`) | Yes (`"sqliteVec": true`, compiled into native binary) | Yes (`"sqlcipher": true`; **cannot** be combined with `turso`/`libsql` flags) | Exact per-ABI delta: **unknown** (compiles SQLite from source) | High-performance JSI binding; avoids system Android SQLite extension-loading blocks. Sources: [OP-SQLite docs](https://op-engineering.github.io/op-sqlite/), [GitHub](https://github.com/OP-Engineering/op-sqlite) |
| **`drift`** + `FTS5` + `sqlite3_vec` | Flutter / Dart | Yes (`modules: [fts5]` in `build.yaml`; supports `bm25()` and `highlight()`) | Yes via **`sqlite3_vec`** (`loadSqliteVec()` registered process-wide; `vec0` managed via `customStatement` / `customSelect`, not Drift codegen) | Yes via `SQLite3MultipleCiphers` (`source: sqlite3mc`; supports migrating SQLCipher via `PRAGMA cipher = 'sqlcipher'; PRAGMA legacy = 4;`) | Exact per-ABI delta: **unknown** | Strongest type-safe SQL ergonomics in Flutter. `vec0` takes raw little-endian `float32` `Uint8List` blobs and links via `rowid`. Sources: [Drift docs](https://drift.simonbinder.eu/), [`sqlite3_vec`](https://pub.dev/packages/sqlite3_vec) |
| **`ObjectBox`** (v4.0+) | Flutter / Dart, Android, iOS (**no official RN binding**) | Basic string queries (no FTS5 BM25) | **Native HNSW ANN** (`@HnswIndex`, `floatVector`, cosine/euclidean/dot) | Enterprise/proprietary sync features vary (**unknown** whether free OSS tier encrypts DB at rest) | Reportedly ~1–3 MB depending on ABI split (exact current per-ABI figure: **unknown**) | Best pure mobile vector index algorithm (HNSW), but lacks FTS5/BM25 and lacks official React Native support. Sources: [ObjectBox docs](https://objectbox.io/), [pub.dev](https://pub.dev/packages/objectbox) |
| **`WatermelonDB`** | React Native / Web | Not built in (requires custom native SQLite queries/bridge) | Not built in (store BLOB/JSON + brute force or custom extension) | Not built in out of box | Small (wraps SQLite) | Sync/observable-focused ORM; awkward fit if hybrid FTS5 + vector search is core. |
| **`Isar`** | Flutter / Dart | Basic multi-entry token index (no BM25 ranking) | **No** native vector index | **No** native built-in encryption documented in search | Unknown | **High maintenance risk:** original creator stalled development; community continues via **`isar_community`**. Avoid for new greenfield vector+FTS5 apps. Sources: [isar.dev](https://isar.dev/), [GitHub `isar`](https://github.com/isar/isar), [`isar_community`](https://github.com/isar-community/isar-community) |

### Key `sqlite-vec` Constraints on Mobile

1. **Exhaustive brute-force KNN only:** `sqlite-vec`'s `vec0` virtual tables have **no HNSW/IVF ANN index** out of the box. At personal-vault scale (1k–20k documents), exact linear scans are generally practical — especially with quantization — whereas scanning >50k high-dim `float32` vectors on low-end mobile CPUs risks noticeable latency (exact device latency: **unknown**).
2. **Quantization + `mmap` drastically shrink footprint:** `sqlite-vec` supports `float32`, `int8` scalar quantization, and 1-bit binary (`bit`) vectors with Hamming distance (32× smaller). Using `PRAGMA mmap_size` helps read shadow tables efficiently.
3. **iOS static linking requirement:** Apple disallows dynamic runtime `dlopen` (`sqlite3_load_extension`) of downloaded libraries on iOS; `sqlite-vec` must be statically compiled / bundled as an auto-extension inside the app binary (both `expo-sqlite` and `op-sqlite` handle this at build time).
4. **Pre-v1 stability:** `sqlite-vec` is pre-v1 (`0.x`), so internal virtual table syntax/formats can change across versions. Sources: [`sqlite-vec` docs](https://alexgarcia.xyz/sqlite-vec/), [GitHub](https://github.com/asg017/sqlite-vec).

### Hybrid Search Pattern (FTS5 + `sqlite-vec` + SQL Filters)

Both virtual tables share the document's integer `rowid`:
- **Structured filter** narrows candidate `rowid`s (e.g., `doc_type = 'receipt' AND date >= ...`).
- **FTS5** ranks keyword hits via `bm25()`.
- **`sqlite-vec`** ranks semantic hits via `MATCH` + `k` (`distance`).
- Combine ranks in SQL CTEs using **Reciprocal Rank Fusion (RRF)**: `score = 1/(k + rank_fts) + 1/(k + rank_vec)`.

### FTS5 Tokenizer Caveat for Regional Scripts

- **Default `unicode61`**: Splits on whitespace and punctuation. Works well for Latin scripts and **space-delimited non-Latin scripts** (e.g., Hindi/Devanagari, Russian, Greek).
- **Spaceless scripts** (e.g., Chinese, Japanese, Thai): `unicode61` treats contiguous runs as one giant token, breaking substring search. Use **`tokenize='trigram'`** (overlapping 3-character sequences) for those scripts; note substrings shorter than 3 characters cannot use the trigram index directly for indexed lookup. Source: [SQLite FTS5 official docs](https://www.sqlite.org/fts5.html).

### Vector Storage Footprint Math (10,000 Documents)

Exact raw payload size (excluding SQLite page overhead/shadow table framing):

| Dimensions & Format | Bytes / Vector | Storage for 10,000 Docs | Storage for 50,000 Docs |
| :--- | :---: | :---: | :---: |
| 384-dim `float32` (MiniLM / BGE-small / e5-small) | 1,536 B | **14.6 MB** | 73.2 MB |
| 768-dim `float32` (EmbeddingGemma default) | 3,072 B | **29.3 MB** | 146.5 MB |
| 256-dim `float32` (EmbeddingGemma MRL) | 1,024 B | **9.8 MB** | 48.8 MB |
| 768-dim `int8` quantized | 768 B | **7.3 MB** | 36.6 MB |
| 256-dim `int8` quantized | 256 B | **2.4 MB** | 12.2 MB |
| 768-dim `bit` (binary, Hamming) | 96 B | **0.92 MB** | 4.6 MB |

---

## 3. Lightweight Embedding Generation: On-Device vs Cloud APIs

### On-Device Embedding Models

| Model | Params / Size on Disk | RAM / Runtime | Dims (MRL?) | Context | Multilingual | Mobile Latency | Mobile Runtimes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **EmbeddingGemma (v1)** (`embeddinggemma-300m`) | 308M params; ~1.2 GB FP32; **~180–230 MB** LiteRT/Q8; **~≤160 MB** Q4 | <200 MB RAM quantized | **768** (MRL: 512, 256, 128) | 2,000 tokens | **100+ languages** | ~15–22 ms reported on EdgeTPU (256-token block); general CPU/iOS: **unknown** | LiteRT / LiteRT-LM (`flutter_edge_ai_litertlm`, `react-native-litert-lm`) |
| **EmbeddingGemma 2** | 740M modular total (270M text + 170M vision + 300M audio); **~165 MB** LiteRT-LM text-only to **~485 MB** full multimodal | Depends on loaded encoders (**unknown** exact peak RAM) | **768** (MRL: 512, 256, 128) | **8,192 tokens** | **100+ languages** (text, code, image, audio, video) | **unknown** (varies by device/NPU) | LiteRT-LM (`flutter_edge_ai_litertlm`, `react-native-litert-lm`) |
| **`all-MiniLM-L6-v2`** (ONNX INT8) | **~22–25 MB** INT8 weight file (~80–91 MB full repo / ExecuTorch XNNPACK) | Low | **384** (no MRL) | 256 tokens | **English only** | **unknown** | `onnxruntime-react-native`, `react-native-executorch` (`useTextEmbedder`), `flutter_onnxruntime` |
| **`bge-small-en-v1.5`** (ONNX INT8) | **~32.4 MB** INT8 (down from ~127 MB FP32) | Low | **384** (no MRL) | 512 tokens | **English only** | **unknown** | `onnxruntime-react-native`, `flutter_onnxruntime` |
| **`multilingual-e5-small`** (ONNX INT8) | **~112.8 MB** INT8 (down from ~448 MB FP32) | Moderate | **384** (no MRL) | 512 tokens | **100+ languages** | **unknown** | `onnxruntime-react-native`, `flutter_onnxruntime` |
| **MediaPipe Universal Sentence Encoder** | **6.12 MB** FP32 `.tflite` | Very low | **100** | Short text | Primarily English / limited (exact coverage **unknown**) | Very fast (**unknown** exact ms) | MediaPipe Text Embedder / LiteRT |

**Runtime binary-size caveats:**
- **`onnxruntime-react-native`** and **`flutter_onnxruntime`**: Prebuilt binaries include broad operator sets (tens of MB). Both support **custom reduced-operator builds** using `.ort` format + `--include_ops_by_config` to shrink native size. Exact post-reduction size: **unknown**. (`flutter_onnxruntime` v1.5.1+ supports Android 16 KB page alignment.)
- **`react-native-executorch`** (Software Mansion): Modular `package.json` feature flags (e.g., `"textEmbeddings"`) download only required native libraries/backends (XNNPACK, Core ML, Vulkan).
- **Download strategy:** Never bundle a 110–485 MB embedding model inside the initial App Store / Play Store binary — download on demand post-install into app storage (note: **EmbeddingGemma** requires accepting license terms if distributing directly from Hugging Face; verify redistribution license before shipping).

Sources: [Google EmbeddingGemma blog](https://developers.googleblog.com/), [`litert-community/embeddinggemma-300m`](https://huggingface.co/litert-community/embeddinggemma-300m), [EmbeddingGemma 2 Hugging Face](https://huggingface.co/), [LiteRT-samples](https://github.com/google-ai-edge/litert-samples), [`react-native-executorch` docs](https://docs.swmansion.com/react-native-executorch/), [`flutter_onnxruntime`](https://pub.dev/packages/flutter_onnxruntime), [`flutter_edge_ai_litertlm`](https://pub.dev/packages/flutter_edge_ai_litertlm), [`react-native-litert-lm`](https://github.com/), ONNX INT8 model cards ([`all-MiniLM-L6-v2`](https://huggingface.co/onnx-community/all-MiniLM-L6-v2-ONNX), [`bge-small-en-v1.5`](https://huggingface.co/Teradata/bge-small-en-v1.5), [`multilingual-e5-small`](https://huggingface.co/Teradata/multilingual-e5-small), [MediaPipe USE](https://huggingface.co/)).

### Cloud Embedding APIs

*Assumed document size for cost comparison: **500 text tokens per document** (= 500,000 tokens per 1,000 documents).*

| Model | Input Types | Max Input Tokens | Output Dims (MRL) | Price (per 1M tokens) | Cost / 1,000 Docs (500 tok/doc) | Data / Privacy Terms |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **OpenAI `text-embedding-3-small`** | Text | 8,191 | 1,536 default (flexible shortening) | **$0.02** Standard (Batch: **unknown**) | **$0.01** | Check OpenAI API data-retention policy (not verified in this pass) |
| **Gemini `gemini-embedding-001`** *(June 2025, stable)* | Text | 2,048 | 128–3,072 (rec: 768, 1536, 3072) | **$0.15** Standard / **$0.075** Batch (Free Tier: $0) | **$0.075** Standard / **$0.0375** Batch | Free Tier: **used to improve products**. Paid Tier: **not used**. |
| **Gemini `gemini-embedding-2`** *(April 2026, stable)* | Text, image, video, audio, PDF | 8,192 | 128–3,072 (rec: 768, 1536, 3072) | Text: **$0.20** Std / **$0.10** Batch; Image: **$0.45/1M ($0.00012/img)** Std / **$0.00006/img** Batch | Text: **$0.10** Std / **$0.05** Batch; 1 img/doc: **$0.12** Std / **$0.06** Batch | Free Tier: **used to improve products**. Paid Tier: **not used**. |

> **Important privacy note for sensitive docs (IDs, prescriptions, bills):** If using cloud extraction *and/or* cloud embeddings, the **Gemini Free Tier cannot be used for real user documents** because Google's Terms allow using free-tier content to improve products. Paid Tier explicitly disables that. For zero third-party exposure of extracted text at search-indexing time, on-device `EmbeddingGemma` / `multilingual-e5-small` eliminates the extra API call altogether.

Sources: Gemini API docs (`gemini-embedding-001`, `gemini-embedding-2`, Pricing — retrieved directly from official `gemini-api-guides`), [OpenAI Embeddings docs](https://platform.openai.com/docs/guides/embeddings).

---

## 4. Cloud-Sync Alternatives (For Privacy & Storage Decision)

*Scale assumption for comparison:* **1,000 users, 10,000 documents total** (~10 docs/user avg).
- **Photo/blob storage:** At ~1 MB/encrypted photo = **~10 GB** (at ~300 KB compressed WebP/JPEG = **~3 GB**).
- **Structured DB + FTS + vectors:** ~10–50 MB (tiny — easily fits every free tier!).

*(If the product instead reaches 1,000 users × 100 docs = 100k docs / ~30–100 GB photos, photo storage & egress completely dominate costs.)*

| Stack | Free Tier Limits | Paid Tier & Overages | Vector & FTS Support | Encryption & E2EE Considerations | Est. Cost at 10k Docs / 1k Users (~10 GB photos) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Supabase** (Postgres + `pgvector` + Storage + Auth) | **50,000 MAU**, **500 MB** DB, **1 GB** Storage, **5 GB** egress (+5 GB cached), 2 projects. **Pauses after 1 week inactivity.** | **Pro: $25/mo** (incl. $10 Micro compute credit): 100k MAU ($0.00325/extra), 8 GB DB ($0.125/GB), **100 GB Storage** ($0.0213/GB), **250 GB egress** ($0.09/GB) | `pgvector` + Postgres `tsvector` FTS | **AES-256 at rest**, **TLS 1.2/1.3 in transit**. **No built-in E2EE** — server sees plaintext for SQL/pgvector queries. Client-side encrypted photo blobs work fine in Storage. | **$25/mo** (Pro) — Free tier caps out at 1 GB photo storage |
| **Firebase** (Firestore + Cloud Storage + Auth) | **Spark ($0):** Firestore 1 GiB, 50k reads/day, 20k writes/day, 20k deletes/day, 10 GiB egress/mo. Newer projects generally require Blaze for full Cloud Storage/Functions usage. | **Blaze (PAYG):** Keeps free quotas. Example `us-central1`: ~$0.03–$0.06/100k reads, ~$0.09–$0.18/100k writes, ~$0.15/GiB DB; GCS ~$0.02–$0.10/GB storage, ~$0.12–$0.15/GB egress | Firestore `findNearest` vector search (max **2,048 dims**; server SDKs); FTS available in Firestore Enterprise (`search()`) | **AES-256 at rest** (optional **CMEK** via Cloud KMS), TLS in transit. Firestore Security Rules + IAM. **No built-in E2EE** if querying server-side. | **~$0–$2/mo** + egress (assuming low reads/writes & ~10 GB GCS storage; requires Blaze billing account + budget alerts) |
| **PowerSync** (sync layer over Postgres / Supabase) | **Free ($0):** 2 GB synced/mo, 500 MB hosted data, 50 peak concurrent clients. **Deactivates after 1 week inactivity.** | **Pro: from $49/mo**: 30 GB synced/mo, 10 GB hosted data, 1,000 peak concurrent clients | Syncs to **local SQLite** on device (run FTS5 + `sqlite-vec` locally!) | TLS in transit; **client-side SQLite at-rest encryption** via SQLCipher / `SQLite3MultipleCiphers`. Server sees synced structured rows (no built-in zero-knowledge E2EE). | **$49/mo** (PowerSync Pro) + backend DB (e.g., **$25/mo** Supabase Pro = **$74/mo** total) |
| **Turso / libSQL** (embedded replicas + vector) | **Free ($0):** 100 DBs, **5 GB** storage, 500M rows read/mo, 10M rows written/mo | **Developer: $4.99/mo** (yearly; 9 GB, 2.5B reads, ~10 GB replica sync); **Scaler: ~$24.92/mo yearly / $29 mo** (10k DBs, 24 GB, 100B reads); **Pro: ~$416.58/mo yearly / $499 mo** (BYOK, HIPAA, SOC 2) | Native **vector search** inside SQLite tables + FTS5; official React Native bindings & community `libsql_dart` | Native page-level **AEAD encryption (`AEGIS-256`, `AES-GCM`)** for DB + WAL. Note **BYOK** requires Pro (~$417–$499/mo). Still needs separate blob store for photos (e.g., R2/S3/Supabase Storage). | **$0–$5/mo** for metadata/vectors + external blob storage cost (e.g., ~10 GB photos) |

> **Cost-per-user perspective:** If MVP is **local-first** (on-device SQLite + encrypted local photos, optional manual encrypted backup export to user's own iCloud/Google Drive), recurring backend hosting cost is **$0/month** regardless of user count — directly supporting a free/open utility posture. Moving to hosted sync shifts the recurring floor to **$25/mo (Supabase Pro)** or **$49–$74/mo (PowerSync + Supabase)** before adding any AI extraction spend.

Sources: [Supabase Pricing](https://supabase.com/pricing), [Supabase Security Docs](https://supabase.com/docs), [Firebase Pricing](https://firebase.google.com/pricing), [Firestore Vector Search](https://firebase.google.com/docs/firestore/vector-search), [PowerSync Pricing](https://www.powersync.com/pricing), [PowerSync Encryption Docs](https://docs.powersync.com/), [Turso Pricing](https://turso.tech/pricing), [Turso Encryption & Embedded Replicas Docs](https://docs.turso.tech/).

---

## 5. Practical Recommendations & Open Risks

1. **Recommended MVP search architecture (framework-agnostic):** Use **SQLite + FTS5 + `sqlite-vec` (quantized `int8` or truncated MRL 256-dim) + RRF hybrid ranking** with structured metadata columns on the main table. Keep vector dimensionality at **256 or 384** to stay well under ~15 MB per 10k documents.
2. **Framework trade-off for this specific vault:**
   - Choose **Expo (React Native, Dev Build)** if you want the fastest path to unified CNG config plugins for `expo-camera` (`scanDocumentAsync`), `expo-share-intent`, `expo-sqlite` (`enableFTS`, `useSQLCipher`, `withSQLiteVecExtension`), and `expo-background-task` — and test `useSQLCipher` + `withSQLiteVecExtension` Android builds early (16 KB page alignment).
   - Choose **Flutter** if you prefer Dart type safety with `drift` + `SQLite3MultipleCiphers` + `sqlite3_vec` (or want native HNSW via `ObjectBox` and are willing to give up SQL FTS5 BM25).
3. **Regional script test requirement:** For the upcoming extraction/search spike, verify FTS5 tokenization against the chosen regional scripts: `unicode61` for space-delimited scripts (e.g., Devanagari/Hindi) vs `trigram` for spaceless scripts (e.g., CJK/Thai).
4. **Embedding choice:** Prototype **EmbeddingGemma (308M, LiteRT Q4/Q8)** on-device vs **`text-embedding-3-small` ($0.01/1k docs)** or **`gemini-embedding-001` Paid ($0.075/1k docs, Batch $0.0375/1k docs)** in the spike. If the vault already sends page images to a paid cloud VLM for extraction, cloud text embedding adds only pennies per 1,000 docs without forcing users to download a 160–230 MB model; if privacy/offline indexing is prioritized, download EmbeddingGemma (or `multilingual-e5-small` ~113 MB INT8 ONNX) post-install.
5. **Storage posture:** **Local-first encrypted vault** (SQLCipher / `SQLite3MultipleCiphers` + AES-256-GCM encrypted photos, keys in Keystore/Keychain) is the only option that hits **$0/mo cloud cost** and true device-only privacy. If cloud sync is added later, `op-sqlite` or `drift` + `sqlite-vec` keeps local hybrid search intact even when paired with Supabase/PowerSync or Turso.
