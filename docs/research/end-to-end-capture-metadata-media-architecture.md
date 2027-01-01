# End-to-End Capture, Metadata Extraction, Local Media Storage & Search Architecture

> **Scope & Date:** Primary-source engineering architecture research verified as of **December 26, 2026** for **Doc Vault** — a personal mobile vault that turns photographed everyday documents into searchable records linked to original media.
> **Terminology:** Follows [`CONTEXT.md`](../../CONTEXT.md) strictly: **Document** (a distinct real-world paper/card), **Photo** (a raw picture captured or imported as part of a document; one Document can have multiple Photos), **Vault** (the user's private, searchable collection), **Capture** (taking a new photo inside the app), and **Import** (bringing an existing photo in from the gallery or share sheet).
> **Companion Reports (not duplicated here):**
> - [`vision-extraction-options.md`](./vision-extraction-options.md) — VLM/OCR pricing, token formulas, Devanagari/Hindi coverage, on-device LiteRT-LM artifacts, and API privacy/training defaults.
> - [`mobile-and-search-stack.md`](./mobile-and-search-stack.md) — React Native (Expo) vs Flutter comparison, `FTS5` + `sqlite-vec` + RRF footprint, EmbeddingGemma vs cloud embeddings, and cloud-sync pricing.
> **Source Discipline:** Factual claims cite owning official docs, specs, or package registries (including Gemini API guides retrieved via the official `gemini-api-docs` MCP server). Items that could not be confirmed from primary sources or require device benchmarking are explicitly marked **unknown**.

---

## Executive Summary

1. **Copy-on-ingest into app-private storage — never use gallery URIs as the primary link.** Android `content://` grants expire (or hit the 5,000-grant cap on persistable grants), ML Kit Document Scanner returns temporary cache URIs, and iOS `PHAsset.localIdentifier` breaks on deletion, cross-device sync, or iCloud offloading. Store a **relative Vault key** (e.g., `media/<doc_uuid>/<photo_uuid>.enc`) inside `getNoBackupFilesDir()` / `getFilesDir()` (Android) or `Library/Application Support` (iOS, excluded from backup by default for encrypted blobs or opted out via `isExcludedFromBackup`). Never store absolute filesystem paths in SQLite (iOS container UUIDs change across reinstalls/restores).
2. **Use native scanners for Capture and minimal-permission OS pickers for Import.** Wrap Android **ML Kit Document Scanner** (`play-services-mlkit-document-scanner`, zero `CAMERA` permission, on-device, requires API 21+ and **≥1.7 GB RAM**) and iOS **VisionKit `VNDocumentCameraViewController`**. For gallery Import, use **Android Photo Picker** (avoiding `READ_MEDIA_IMAGES` Play policy rejection) and iOS **`PHPickerViewController`** (copy immediately inside `loadFileRepresentation`'s completion handler). Keep iOS Share Extensions strictly as a **disk-only courier** into an App Group container due to the **~120 MB extension memory limit**.
3. **Treat the database and filesystem as two separate failure domains.** SQLite cannot atomically commit a file write alongside a row insert. Use a **two-phase write protocol** (write temp `.tmp` → fsync/atomic rename → commit DB row) and a **tombstone deletion queue** (`media_deletions`) with periodic startup orphan sweeps.
4. **Run SQLite with production mobile pragmas and strict initialization order.** Execute `PRAGMA key = "x'...'"` (raw 256-bit key in 64-char hex) and `cipher_page_size` *before* any query or extension load, then enable `WAL`, `synchronous = NORMAL`, `foreign_keys = ON` (per connection!), and `busy_timeout = 5000`. Use an **FTS5 external-content table** (`content='documents'`, `content_rowid='id'`) maintained by explicit `ai`/`ad`/`au` triggers, paired with `sqlite-vec` (`vec0`).
5. **Design a durable 3-stage offline pipeline.** Save the Photo and insert the `documents` row with `status='pending'` **immediately** at Capture/Import so a shot is never lost offline. Drain `processing_jobs` opportunistically in the foreground **plus** via OS schedulers (`WorkManager` on Android with `NetworkType.CONNECTED` + exponential backoff; `BGProcessingTask` on iOS). On iOS, choose **`NSFileProtectionCompleteUntilFirstUserAuthentication`** for files accessed by background tasks — strict `NSFileProtectionComplete` causes read/write failures whenever the device is locked.
6. **Hardware-backed key hierarchy + portable encrypted backup.** Encrypt SQLite (SQLCipher / `SQLite3MultipleCiphers`) and Photo blobs (AES-256-GCM with unique 96-bit IVs) using random 256-bit DEKs wrapped by Android Keystore (StrongBox when available) / iOS Keychain (Secure Enclave). Because a local-only encrypted Vault risks permanent data loss when a phone is lost/wiped, ship a user-passphrase-encrypted export archive built from `VACUUM INTO` / `sqlcipher_export()` + encrypted media + `manifest.json`, derived via **Argon2id** (`m=19 MiB, t=2, p=1` minimum per OWASP).

---

## Pillar 1 — Capture, Import & Image Preprocessing Pipeline

### 1.1 Native Document Scanners (Android & iOS)

Using OS-provided document scanners eliminates bundling custom computer-vision models and gives users battle-tested edge detection, perspective deskew, and multi-page capture.

| Attribute | Android: Google ML Kit Document Scanner API | iOS: VisionKit `VNDocumentCameraViewController` |
| :--- | :--- | :--- |
| **Artifact / Framework** | `com.google.android.gms:play-services-mlkit-document-scanner` | `VisionKit` (`VNDocumentCameraViewController`, `VNDocumentCameraScan`) |
| **On-device / Privacy** | **100% on-device** processing; user controls which results are sent back to the app. Source: [Google ML Kit Doc Scanner overview](https://developers.google.com/ml-kit/vision/document-scanner) | **100% on-device** native iOS scanning flow. Source: [Apple `VNDocumentCameraViewController`](https://developer.apple.com/documentation/visionkit/vndocumentcameraviewcontroller) |
| **Permissions** | **No `CAMERA` permission required** — Google Play services owns the camera UI. | Requires `NSCameraUsageDescription` in `Info.plist`. |
| **Dynamic Model / Size** | Models & UI dynamically downloaded via Google Play services (~300 KB APK impact). **Requires Play services** (caveat for de-Googled Android builds). | Built into iOS (**0 MB** binary impact). |
| **Device Requirements** | **API 21+** and **≥1.7 GB total RAM** (throws `MlKitException.UNSUPPORTED` below 1.7 GB). Source: [ML Kit Android guide](https://developers.google.com/ml-kit/vision/document-scanner/android) | iOS 13+ (`VNDocumentCameraViewController.isSupported` check recommended). |
| **Scanner Modes** | `SCANNER_MODE_BASE` (crop/rotate/reorder), `SCANNER_MODE_BASE_WITH_FILTER` (+ filters), `SCANNER_MODE_FULL` (default; + ML stain/finger/shadow removal). | Native UI with auto-capture, crop, color/grayscale/B&W filters, rotate, delete. |
| **Page Limits** | Configurable via `setPageLimit(n)` (e.g., `2` for ID front/back). Also supports `setGalleryImportAllowed(bool)`. | Managed by native VisionKit UI; no built-in `maxPageLimit` parameter on `VNDocumentCameraViewController`. |
| **Output Format** | `RESULT_FORMAT_JPEG` (per-page URIs via `Page#getImageUri()`), `RESULT_FORMAT_PDF` (`Pdf#getUri()` + `getPageCount()`), or both. | `VNDocumentCameraScan` passed to `documentCameraViewController(_:didFinishWith:)`: inspect `scan.pageCount` and call `scan.imageOfPage(at: index) -> UIImage`. |
| **Known Caveats / Lifecycle** | **Temporary cache URIs:** Returned URIs point to app-private cache storage (`cache/mlkit_docscan_ui_client/...`) and are **not guaranteed to persist** — copy immediately via `ContentResolver.openInputStream(uri)`. Source: [ML Kit `GmsDocumentScanningResult`](https://developers.google.com/android/reference/com/google/mlkit/vision/documentscanner/GmsDocumentScanningResult) | **Delegate & memory:** App **must** explicitly call `controller.dismiss(animated: true)` in all delegate callbacks (`didFinishWith`, `didCancel`, `didFailWithError`). Wrap per-page encoding/writing in `autoreleasepool` so scanning many high-res pages does not spike RAM. |

### 1.2 Cross-Platform Wrapper Comparison

Exact API surfaces verified against package registries and official docs (see [`mobile-and-search-stack.md`](./mobile-and-search-stack.md#1-cross-platform-mobile-frameworks-react-native-expo-vs-flutter) for framework-level trade-offs):

| Wrapper | Ecosystem | Underlying Native Engine | Key Options & Outputs | Caveats |
| :--- | :--- | :--- | :--- | :--- |
| **`expo-camera`** `CameraView.scanDocumentAsync(options)` | React Native (Expo Dev Build / CNG) | iOS VisionKit (16+ per Expo docs) + Android ML Kit | `requestPdf`, `maxNumPages` (platform-dependent), `responseType`. Returns `{ pages: string[], pdfUri?: string } \| null`. | Files are written to the app's **cache directory** (`.jpg`); copy immediately into permanent Vault storage. Source: [Expo Camera docs](https://docs.expo.dev/versions/latest/sdk/camera/) |
| **`react-native-document-scanner-plugin`** | React Native | iOS VisionKit + Android ML Kit | `maxNumDocuments` (**Android only**), `croppedImageQuality` (0–100, default 100), `responseType` (`ImageFilePath` default or `Base64`). Returns `{ status, scannedImages }`. | Avoid `Base64` for multi-page high-res captures (memory pressure across JS bridge). Source: [npm](https://www.npmjs.com/package/react-native-document-scanner-plugin) |
| **`google_mlkit_document_scanner`** | Flutter | Android ML Kit (Play services); iOS wrapper support varies (verify target version before relying on iOS parity) | `maximumNumberOfPages`, `galleryImportAllowed`, `scannerMode`, JPEG and/or PDF results. | Heavy dependency on Google Play services on Android. Source: [pub.dev](https://pub.dev/packages/google_mlkit_document_scanner) |
| **`cunning_document_scanner`** | Flutter | iOS VisionKit + Android native scanner (API 24+, iOS 13+) | Returns local image file paths (JPEG/PNG). Simpler cross-platform API; PDF assembly requires a separate package. | Fewer ML filter configuration knobs than ML Kit. Source: [pub.dev](https://pub.dev/packages/cunning_document_scanner) |

### 1.3 Gallery & Share-Sheet Import Nuances

#### Android
- **Photo Picker vs `READ_MEDIA_IMAGES` Play policy:** Google Play's **Photo and Video Permissions policy** restricts `READ_MEDIA_IMAGES` and `READ_MEDIA_VIDEO` on apps targeting Android 13 (API 33+) to apps whose *core functionality* requires broad library access (e.g., gallery apps, file managers). Doc Vault **must** use the system **Photo Picker** (`ActivityResultContracts.PickVisualMedia`), which requires **zero storage permissions** in `AndroidManifest.xml`. Sources: [Android Photo Picker docs](https://developer.android.com/training/data-storage/shared/photopicker), [Google Play Photo & Video Permissions policy](https://support.google.com/googleplay/android-developer/answer/14115180).
- **Share-Sheet (`ACTION_SEND` / `ACTION_SEND_MULTIPLE`):** Parse single `Uri` or `ArrayList<Uri>` from `Intent.EXTRA_STREAM` (using the type-safe API 33+ `getParcelableArrayListExtra(name, Uri::class.java)`). Source: [Android receiving simple data](https://developer.android.com/training/sharing/receive).
- **URI grant lifetime:** Content URIs returned by the Photo Picker or Share Sheet carry temporary `FLAG_GRANT_READ_URI_PERMISSION` access that expires on process death or device reboot. Even if you call `contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)`, Android caps an app at **5,000 persisted grants** (oldest are silently dropped when exceeded), and the user can still delete the source Photo. Always copy bytes immediately into the Vault on receipt. Source: [Android Photo Picker — persistable URI permissions](https://developer.android.com/training/data-storage/shared/photopicker#persist-media-file-access).

#### iOS
- **`PHPickerViewController`:** Does **not** require Photos library permission. Items arrive as `NSItemProvider`; calling `loadFileRepresentation(forTypeIdentifier:)` writes a temporary file whose URL is **valid only for the duration of the completion handler**. Copy or stream the file into your Vault directory *before* the completion handler returns (do not pass the temp URL asynchronously to a queue). Source: [Apple `NSItemProvider.loadFileRepresentation`](https://developer.apple.com/documentation/foundation/nsitemprovider/2888326-loadfilerepresentation).
- **Share Extension memory ceiling (~120 MB):** iOS Share Extensions execute in a constrained extension process; exceeding roughly **120 MB** triggers termination (`EXC_RESOURCE RESOURCE_TYPE_MEMORY`). Treat the Share Extension strictly as a **file courier**:
  1. Restrict accepted types/counts with explicit `NSExtensionActivationRule` keys (e.g., `NSExtensionActivationSupportsImageWithMaxCount`) rather than broad `TRUEPREDICATE`. Source: [Apple App Extension Info.plist keys](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/AppExtensionKeys.html).
  2. Stream each `NSItemProvider` attachment straight to a staging directory inside an **App Group** shared container (`FileManager.default.containerURL(forSecurityApplicationGroupIdentifier:)`). Do **not** decode full images into `UIImage` or run OCR/AI inside the Share Extension.
  3. Record lightweight pending-import metadata (or enqueue via a small manifest file) and hand off ingestion/encryption/AI extraction to the host app on next launch (or via URL scheme open if supported).

### 1.4 Preprocessing Before AI Extraction & Storage

| Step | Concrete Engineering Rule | Rationale / Primary Source |
| :--- | :--- | :--- |
| **1. EXIF Orientation Normalization** | Decode and physically bake `TAG_ORIENTATION` into pixel rows (rotate/flip pixels, then reset orientation tag to `NORMAL`), using **`androidx.exifinterface.media.ExifInterface`** on Android (supports JPEG, PNG, WebP, HEIF) and `ImageIO` / `CGImageSource` on iOS. | Many vision APIs and thumbnails ignore or misread EXIF rotation tags on raw sensor buffers; baking prevents sideways OCR. Source: [AndroidX `ExifInterface`](https://developer.android.com/reference/androidx/exifinterface/media/ExifInterface) |
| **2. Metadata Stripping (Privacy)** | Capture desired archival metadata (e.g., original `DateTimeOriginal` timestamp) into SQLite *first*, then **strip GPS (`TAG_GPS_LATITUDE`, `TAG_GPS_LONGITUDE`, refs), camera serials, maker notes, and embedded thumbnails** from any outbound copy sent to a cloud AI API. | Prevents leaking home/clinic/office coordinates to third-party inference APIs or cloud logs. |
| **3. Storage Format & Compression Tradeoffs** | **JPEG (q80–85)** is universally supported by all vision APIs, ML Kit, VisionKit, and desktop export viewers. **WebP (lossy q80–85)** saves ~25–35% vs JPEG at similar legibility (*exact savings vary by doc photo content — benchmark*). **HEIC** is smallest on iOS but requires transcoding before many cloud vision APIs and Android/Windows export viewers. Keep **one archival vault Photo** (e.g., ≤2048 px long edge, q85 JPEG/WebP) and generate an **ephemeral resized extraction copy** on demand so you never degrade archival originals. | Balances legibility of tiny receipt/prescription text against Vault disk usage (10,000 docs × 300 KB–1 MB = 3–10 GB; see [`mobile-and-search-stack.md`](./mobile-and-search-stack.md#4-cloud-sync-alternatives-for-privacy--storage-decision)). |
| **4. Resolution Targeting for Vision APIs** | Downscale **outbound cloud extraction copies** from 12–50 MP camera captures to **~1,024–1,536 px long edge (~1–2 MP)**:<br>• **Gemini 3 & 4 (`media_resolution`):** `low=280`, `medium=560`, `high` / default `=1120`, `ultra_high=2240` tokens. Explicit `medium` saves tokens on clear scans; `high` is Google's recommended default for images.<br>• **OpenAI Vision:** Legacy GPT-4o tiling fits `2048×2048`, scales shortest side to `768`, then `512×512` tiles; newer `gpt-5-*` / `gpt-4.1-*` models use `32×32` patch grids capped at `1536` patches × model multiplier (see [`vision-extraction-options.md`](./vision-extraction-options.md#3-deep-dive-low-cost-cloud-multimodal-apis)). | Sending raw 12–50 MP uploads wastes bandwidth, mobile battery, and upload latency with little/no OCR gain. Sources: Gemini MCP `gemini-api-guides/media-resolution.md`, [OpenAI Images & Vision](https://platform.openai.com/docs/guides/images-vision) |
| **5. Multi-Photo Document Handling** | Model **Document (1) : Photo (N)** from day one (e.g., ID card front/back, 4-page hospital bill). Assign each Photo an explicit `page_order` (`0, 1, 2, ...`) and optional `role` (`front`, `back`, `page`, `attachment`). Never assume 1 photo = 1 document. | Directly required by [`CONTEXT.md`](../../CONTEXT.md) domain definition of **Document** vs **Photo**. |
| **6. Exact & Near-Duplicate Detection** | • **Exact dedup:** Compute **SHA-256** of the canonical ingested bytes (pre-encryption!) and store it in `document_photos.sha256`. Warn before saving an identical Import twice (avoid silently dropping if user intentionally attaches a blank/copy to a new Document).<br>• **Near-duplicate detection:** Compute a 64-bit perceptual hash (e.g., **dHash** or **pHash** on a normalized grayscale thumbnail) to flag re-photographed or re-compressed copies via Hamming distance. *Note: Exact threshold (e.g., ≤6–10 bits) on messy rotated document photos must be tuned against your test corpus (**unknown** until benchmarked).* | SHA-256 catches accidental double-imports cheaply; perceptual hashes catch WhatsApp-recompressed screenshots of the same receipt. |

---

## Pillar 2 — Local Media Storage & Database-to-Media Linking

### 2.1 Why OS Gallery URIs Fail as Primary Links

| External Identifier | Why It Breaks as a Primary Vault Link |
| :--- | :--- |
| **Android `content://` URI** (Photo Picker, Share Sheet, `MediaStore`) | Temporary `FLAG_GRANT_READ_URI_PERMISSION` expires on process death/reboot; persistable grants cap at **5,000**; user deleting/cleaning Photos breaks the link; Scoped Storage blocks direct raw filesystem paths. Sources: [Android Photo Picker](https://developer.android.com/training/data-storage/shared/photopicker), [Android Data & File Storage](https://developer.android.com/training/data-storage) |
| **ML Kit Document Scanner URI** | Points to app-private temporary **cache** (`mlkit_docscan_ui_client/...`) that the OS or Play services can evict at any time. |
| **iOS `PHAsset.localIdentifier`** | Strictly **device-local** (invalid across iCloud-synced devices — Apple provides `PHCloudIdentifier` for cross-device lookups); breaks permanently if the user deletes the photo from Photos; assets with iCloud "Optimize Storage" may not exist locally until fetched with `isNetworkAccessAllowed = true` (breaking offline Vault viewing!). Sources: [Apple `PHAsset`](https://developer.apple.com/documentation/photokit/phasset), [Apple `PHImageRequestOptions.isNetworkAccessAllowed`](https://developer.apple.com/documentation/photokit/phimagerequestoptions/1616964-isnetworkaccessallowed) |

**Recommendation:** **Always copy-on-ingest** into app-private sandboxed encrypted Vault storage. Optionally persist `source_external_uri` and `source_origin` (`camera_capture` / `gallery_import` / `share_sheet`) solely as non-authoritative provenance metadata (e.g., to hint "delete original from gallery?" right after import).

### 2.2 Exact OS Storage Paths, Backup Rules & Data Protection

#### Android
| Directory / API | Included in Auto Backup? | OS Eviction Risk | Recommended Doc Vault Use |
| :--- | :--- | :--- | :--- |
| `Context.getFilesDir()` | **Yes** (default) — subject to **25 MB per-app Auto Backup quota**! | Safe (only removed on uninstall/clear data) | Only small config files if Auto Backup is wanted; **do NOT store Vault Photos here if Auto Backup is enabled** (exceeds 25 MB silently). |
| `Context.getNoBackupFilesDir()` | **No** (excluded from both cloud backup & D2D by default) | Safe (persists until uninstall) | **Recommended for encrypted Vault media blobs & thumbnails** (`vault/media/...`, `vault/thumbs/...`) and/or encrypted SQLite DB if backup is handled explicitly via our portable export archive. |
| `Context.getDatabasePath()` | **Yes** (default) — counts toward 25 MB quota | Safe | Encrypted SQLite DB — **explicitly exclude** in `data_extraction_rules.xml` so an orphaned DB without its Keystore-wrapped key isn't restored onto a new phone! |
| `Context.getCacheDir()` | **No** | OS evicts under storage pressure | Ephemeral scanner outputs, outbound resized API staging copies, short-lived decrypted thumbnails only. |
| `MediaStore` | User-visible gallery | User can delete anytime | Never for Vault originals (defeats privacy & encryption). Only use for explicit "Save copy to gallery" export. |

- **Critical Android 12+ (API 31+) Backup Gotcha:** Setting `android:allowBackup="false"` disables cloud backup, **but does NOT guarantee Device-to-Device (D2D) transfers are blocked** across all OEMs. For apps targeting API 31+, define **`android:dataExtractionRules="@xml/data_extraction_rules"`** and explicitly `<exclude>` domains (`root`, `file`, `database`, `sharedpref`, `external`) under **both** `<cloud-backup>` and `<device-transfer>` — because hardware-backed Android Keystore keys do not transfer to a new device anyway, restoring encrypted files/DB without their key leaves them permanently unreadable. Sources: [Android Auto Backup](https://developer.android.com/guide/topics/data/autobackup), [Android 12 backup/D2D changes](https://developer.android.com/about/versions/12/backup-restore).

#### iOS
| Directory / API | Backed Up by iCloud/iTunes? | OS Eviction Risk | Recommended Doc Vault Use |
| :--- | :--- | :--- | :--- |
| `Library/Application Support/` | **Yes** by default — **set `URLResourceValues.isExcludedFromBackup = true`** | Safe | **Recommended for encrypted SQLite DB, Vault media blobs, and thumbnails** (hidden from Files app / user browsing). Source: [Apple File System Basics](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/FileSystemOverview/FileSystemOverview.html) |
| `Documents/` | **Yes** by default | Safe | Reserve for user-visible exported archives (e.g., encrypted backup exports) if Files app exposure is enabled. |
| `Library/Caches/` / `tmp/` | **No** | OS purges under low disk space | Scanner temp files, Share Extension staging intermediates (after handoff), ephemeral decrypted viewer copies. |
| **App Group container** (`group.<bundle>`) | Depends on subfolder & `isExcludedFromBackup` | Safe for app-support subdirs | **Only** transient Share Extension → host app handoff queue (`incoming/`). Host app drains and deletes immediately on launch. |

- **iOS Data Protection Classes & Background Task Interaction:**
  - `NSFileProtectionComplete` (Class A): Decryption key is purged ~10 s after device lock. **Any `BGProcessingTask` or background queue waking while locked will FAIL with read/write/permission errors** on Class A files.
  - `NSFileProtectionCompleteUnlessOpen` (Class B): Already-open file handles remain usable after lock, but closed files cannot be reopened until unlock (good for in-flight downloads, brittle for cold-launched background tasks).
  - `NSFileProtectionCompleteUntilFirstUserAuthentication` (Class C — iOS default for most app files): Encrypted at rest on reboot until first unlock; once unlocked once, **remains accessible to `BGProcessingTask` even while the screen is locked**. **Recommended** for the encrypted Vault DB and `media/*.enc` blobs (which are *additionally* encrypted by our app-layer SQLCipher / AES-256-GCM keys!). Sources: [Apple Data Protection](https://support.apple.com/guide/security/data-protection-classes-secb010e978a/web), [Apple `FileProtectionType`](https://developer.apple.com/documentation/foundation/fileprotectiontype).

### 2.3 Canonical Relative-Key Linking Pattern

**Never store absolute filesystem paths in SQLite.** On iOS, an app's sandbox container UUID (`/var/mobile/Containers/Data/Application/<UUID>/`) can change across updates, reinstalls, or restores; storing absolute paths silently breaks every Photo link. Instead, resolve a single runtime `VAULT_ROOT` directory on startup and store **relative Vault keys** in SQLite:

- **UUID-keyed layout (recommended for multi-document ownership clarity):** `media/<doc_uuid>/<photo_uuid>.enc` and `thumbs/<doc_uuid>/<photo_uuid>.thumb.enc`
- **Alternative content-addressed layout (deduplicates disk bytes automatically):** `objects/<sha256_prefix_2>/<sha256>.enc` *(tradeoff: requires ref-counting before deleting shared blobs so deleting Document A doesn't break Document B if both linked the same Photo).*

| Metadata Field (`document_photos`) | Purpose |
| :--- | :--- |
| `vault_key` | Relative path under `VAULT_ROOT` (e.g., `media/<doc_uuid>/<photo_uuid>.enc`). |
| `thumb_key` | Relative path to pre-generated encrypted thumbnail (e.g., `thumbs/<doc_uuid>/<photo_uuid>.thumb.enc`). |
| `mime_type` | Canonical stored format (e.g., `image/jpeg`, `image/webp`). |
| `width_px`, `height_px` | Post-orientation-normalization dimensions (avoids decoding full image just for UI layout aspect ratio). |
| `byte_size` | Plaintext byte length (or ciphertext size — document which explicitly; store both if integrity-checking ciphertext). |
| `sha256` | Hex SHA-256 of canonical **plaintext** bytes (for exact dedup & post-decrypt verification). |
| `perceptual_hash` | Optional 64-bit dHash/pHash integer for near-duplicate checks. |
| `captured_at_ms` | Original EXIF `DateTimeOriginal` (UTC epoch ms if available), separate from `ingested_at_ms`. |
| `page_order` | 0-indexed ordering within parent Document (`0` = cover / ID front, `1` = back, etc.). |
| `enc_key_version`, `enc_nonce` | Key version ID (supports future DEK rotation) + unique base64/BLOB IV (if not prepended inside the `.enc` envelope). |
| `source_origin`, `source_external_uri` | Optional non-authoritative provenance (`capture`, `gallery_import`, `share_sheet`). |

### 2.4 Thumbnails, Whole-File vs Chunked AES-GCM & Memory-Safe Rendering

- **Thumbnail sizing:** Generate a small **320–480 px long-edge** JPEG/WebP thumbnail (~15–40 KB) at ingest and encrypt it separately (`thumbs/...`). List/grid views only decrypt tiny thumbnails instead of decoding 12 MP photos while scrolling.
- **Whole-file vs chunked AES-256-GCM:**
  - **NIST SP 800-38D requirements:** Use a **96-bit (12-byte) IV/nonce** that is **strictly unique per (key, encryption invocation)** — reusing a nonce under the same key breaks both confidentiality and authentication. Total data per key stays well under $2^{32}$ invocations (using random 96-bit CSPRNG nonces for personal-vault scale of $10^4\text{–}10^5$ files gives negligible collision probability; or use a persistent counter / per-file random DEK wrapped by the master key for mathematical zero-reuse guarantees). Theoretical max plaintext per single GCM call is $2^{64}-1$ bits, with practical security limits tied to total blocks processed. Source: [NIST SP 800-38D](https://csrc.nist.gov/publications/detail/sp/800-38d/final).
  - **Whole-file AES-256-GCM (recommended for Photos ≤10 MB):** Format envelope `[version:1B][key_id:2B][nonce:12B][ciphertext][auth_tag:16B]`. Pass `AAD = vault_key || doc_uuid || photo_uuid` so an attacker cannot silently swap encrypted files between two Document rows! Simple, single auth-tag check, zero framing bugs. Peak memory is ~2× file size during decrypt (trivial for 300 KB–2 MB JPEGs; watch Base64 overhead in JS bridges like `expo-crypto` — prefer native binary APIs where available).
  - **Chunked/streaming AEAD (recommended if adding large multi-page PDFs >10–20 MB):** Split into 64 KB–1 MB chunks with deterministic nonce derivation (`base_nonce XOR chunk_index`) and a final-chunk flag byte in AAD (preventing truncation/reordering attacks — standard `STREAM` pattern).
- **Memory-safe rendering (avoid plaintext leaks on disk):**
  - Prefer **in-memory decryption** directly to image bytes / native memory buffer for thumbnails and viewer images whenever the framework allows (note: check React Native `<Image>` memory/data-URI overhead vs native view module; **unknown** exact peak RAM difference per framework without profiling).
  - If a third-party viewer component forces a file URI (e.g., PDF viewer), decrypt into `cacheDir/viewer_tmp/<random>.bin`, enforce `NSFileProtectionComplete` (iOS) while active, **unlink immediately on screen unmount**, and **wipe `cacheDir/viewer_tmp/` unconditionally on every app launch/background transition**.

### 2.5 Referential Integrity & Orphan Garbage Collection

Because SQLite transactions **cannot** span POSIX filesystem writes/deletes, enforce consistency with a **two-phase write + durable delete queue**:

```text
INGEST (Capture / Import)
  1. Write encrypted bytes  ->  <VAULT_ROOT>/tmp/<uuid>.tmp
  2. fsync() file descriptor (if supported by runtime) + atomic rename()  ->  <VAULT_ROOT>/media/<doc>/<photo>.enc
  3. Repeat for thumbnail  ->  <VAULT_ROOT>/thumbs/<doc>/<photo>.thumb.enc
  4. BEGIN IMMEDIATE TRANSACTION:
       INSERT INTO documents (...) VALUES (...);
       INSERT INTO document_photos (...) VALUES (...);
       INSERT INTO processing_jobs (...) VALUES (...);
     COMMIT;
  5. If Step 4 fails/rolls back: unlink the newly renamed .enc files (best effort; orphan sweep catches crashes).

DELETE (Document or Photo)
  1. BEGIN IMMEDIATE TRANSACTION:
       INSERT INTO media_deletions (vault_key) SELECT vault_key FROM document_photos WHERE ...;
       INSERT INTO media_deletions (vault_key) SELECT thumb_key FROM document_photos WHERE ...;
       DELETE FROM documents WHERE id = ?;   -- ON DELETE CASCADE cleans document_photos, extracted_fields, jobs, triggers clean FTS5
     COMMIT;
  2. Outside transaction: pop rows from media_deletions, unlink files (ignore ENOENT), DELETE row from media_deletions.

PERIODIC / STARTUP ORPHAN SWEEP (idle maintenance)
  1. Retry any remaining rows in media_deletions.
  2. Delete any stale files in <VAULT_ROOT>/tmp/ older than 1 hour.
  3. List files under media/ and thumbs/; unlink any file whose relative key is NOT in document_photos
     (with a 5-minute mtime grace period so an in-flight ingest isn't deleted!).
  4. Flag any document_photos row whose file is missing on disk as status='missing_media' for user surfacing (never silently drop).
```

---

## Pillar 3 — Local Database Schema, Metadata Model & Hybrid Search Wiring

### 3.1 Critical SQLite Pragmas & Connection Init Order

Execute **in this exact order** on **every** opened connection (including background workers):

```sql
-- 1. Keying MUST precede every other query or schema read (SQLCipher).
--    Raw 256-bit key formatted as 64 hex chars (x'...') avoids PBKDF2 cost on a random high-entropy key.
PRAGMA key = "x'<64-hex-chars>'";
PRAGMA cipher_page_size = 4096;          -- Default in SQLCipher 4; explicit for portability

-- 2. Verify key immediately on a read (throws SQLITE_NOTADB if wrong key/corrupt)
--    SELECT count(*) FROM sqlite_master;

-- 3. Load statically linked sqlite-vec extension (via driver API, e.g., loadExtensionAsync / loadSqliteVec)

-- 4. Reliability & concurrency pragmas
PRAGMA journal_mode = WAL;               -- Persistent; concurrent readers + single writer
PRAGMA synchronous = NORMAL;             -- Safe vs app/OS crashes in WAL; fast commits
PRAGMA foreign_keys = ON;                -- MUST be set per connection! Off by default in SQLite
PRAGMA busy_timeout = 5000;              -- Wait up to 5 s on SQLITE_BUSY before throwing
```

- **WAL checkpointing:** SQLite auto-checkpoints at ~1,000 WAL pages. Explicitly invoke `PRAGMA wal_checkpoint(TRUNCATE);` before raw file operations or when compacting after bulk imports/deletes. Note: for portable backups, prefer `VACUUM INTO` or `sqlcipher_export()` instead of raw file copies while WAL is active. Sources: [SQLite WAL](https://www.sqlite.org/wal.html), [SQLite Pragmas](https://www.sqlite.org/pragma.html), [SQLCipher API](https://www.zetetic.net/sqlcipher/sqlcipher-api/).

### 3.2 Normalized Reference DDL (SQLite + FTS5 + `sqlite-vec`)

Grounded in [SQLite FTS5 External Content Tables](https://www.sqlite.org/fts5.html#external_content_tables) and [`sqlite-vec` `vec0` docs](https://alexgarcia.xyz/sqlite-vec/features/vec0.html):

```sql
-- Core Document record (1:N with Photos). Integer `id` doubles as FTS5/vec0 rowid.
CREATE TABLE documents (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid                TEXT    NOT NULL UNIQUE,              -- Stable ID for vault paths & exports
    status              TEXT    NOT NULL DEFAULT 'pending'    -- 'pending'|'processing'|'ready'|'needs_review'|'failed'
                        CHECK (status IN ('pending','processing','ready','needs_review','failed')),
    title               TEXT    NOT NULL DEFAULT '',
    doc_type            TEXT,                                 -- e.g., 'receipt','bill','id_card','prescription','warranty','certificate','letter','note'
    issuer              TEXT,                                 -- Merchant, hospital, authority, bank
    doc_date            TEXT,                                 -- ISO-8601 'YYYY-MM-DD' (nullable, never hallucinated)
    amount_minor_units  INTEGER,                              -- Exact integer cents/paise (avoid IEEE 754 floats for money!)
    currency            TEXT,                                 -- ISO-4217 e.g. 'INR','USD'
    raw_ocr_text        TEXT    NOT NULL DEFAULT '',          -- Retained for FTS fallback even when JSON misses fields
    user_notes          TEXT    NOT NULL DEFAULT '',
    metadata_json       TEXT    NOT NULL DEFAULT '{}',        -- Doc-type-specific flexible fields (strictly validated JSON)
    -- Versioning for selective non-destructive re-indexing
    schema_version      INTEGER NOT NULL DEFAULT 1,
    extraction_model_id TEXT,
    prompt_version      TEXT,
    embedding_model_id  TEXT,
    user_verified_at_ms INTEGER,
    created_at_ms       INTEGER NOT NULL,
    updated_at_ms       INTEGER NOT NULL,
    -- Fast structured filter generated column example (VIRTUAL saves disk; STORED avoids JSON parse on read)
    invoice_number      TEXT GENERATED ALWAYS AS (json_extract(metadata_json, '$.invoice_number')) VIRTUAL
);

CREATE INDEX idx_docs_status   ON documents(status);
CREATE INDEX idx_docs_type_dt  ON documents(doc_type, doc_date DESC);
CREATE INDEX idx_docs_issuer   ON documents(issuer);
CREATE INDEX idx_docs_invoice  ON documents(invoice_number) WHERE invoice_number IS NOT NULL;

-- 1:N Photos belonging to a Document (front/back of ID, multi-page bills)
CREATE TABLE document_photos (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid                TEXT    NOT NULL UNIQUE,
    document_id         INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_order          INTEGER NOT NULL DEFAULT 0,
    role                TEXT    NOT NULL DEFAULT 'page',      -- 'page'|'front'|'back'|'attachment'
    vault_key           TEXT    NOT NULL UNIQUE,              -- Relative key ONLY: media/<doc_uuid>/<photo_uuid>.enc
    thumb_key           TEXT    NOT NULL UNIQUE,              -- Relative key ONLY: thumbs/<doc_uuid>/<photo_uuid>.thumb.enc
    mime_type           TEXT    NOT NULL,
    width_px            INTEGER NOT NULL,
    height_px           INTEGER NOT NULL,
    byte_size           INTEGER NOT NULL,                     -- Plaintext byte length
    sha256              TEXT    NOT NULL,                     -- Lowercase hex SHA-256 of canonical plaintext bytes
    perceptual_hash     INTEGER,                              -- Optional 64-bit dHash/pHash
    enc_key_version     INTEGER NOT NULL DEFAULT 1,
    enc_nonce           BLOB    NOT NULL,                     -- 12-byte unique IV (if not stored solely in file header)
    source_origin       TEXT    NOT NULL DEFAULT 'capture',   -- 'capture'|'gallery_import'|'share_sheet'
    source_external_uri TEXT,                                 -- Optional provenance ONLY (never primary link!)
    captured_at_ms      INTEGER,                              -- Original EXIF DateTimeOriginal if present
    ingested_at_ms      INTEGER NOT NULL,
    UNIQUE(document_id, page_order)
);

CREATE INDEX idx_photos_doc    ON document_photos(document_id, page_order);
CREATE INDEX idx_photos_sha256 ON document_photos(sha256);

-- Normalized per-field provenance (confidence + user-override protection on re-scan!)
CREATE TABLE extracted_fields (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    field_key       TEXT    NOT NULL,                         -- e.g., 'issuer','doc_date','total_amount','rx_doctor'
    value_text      TEXT,
    value_num       REAL,
    value_int       INTEGER,
    confidence      REAL,                                     -- 0.0–1.0 if reported (nullable; LLMs rarely calibrate well)
    source          TEXT    NOT NULL DEFAULT 'ai'             -- 'ai'|'ocr'|'user'
                    CHECK (source IN ('ai','ocr','user')),
    user_overridden INTEGER NOT NULL DEFAULT 0 CHECK (user_overridden IN (0,1)),
    model_id        TEXT,
    updated_at_ms   INTEGER NOT NULL,
    UNIQUE(document_id, field_key)
);

-- Durable background job queue (survives offline, crashes, app kills)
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
    idempotency_key TEXT    NOT NULL UNIQUE,                  -- e.g., 'extract:<doc_uuid>:v1'
    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL
);

CREATE INDEX idx_jobs_due ON processing_jobs(state, next_run_at_ms);

-- Two-phase filesystem delete queue (ensures no leaked ciphertext blobs)
CREATE TABLE media_deletions (
    vault_key    TEXT    PRIMARY KEY,
    queued_at_ms INTEGER NOT NULL
);

-- External-content FTS5 virtual table (zero duplicate text storage!)
CREATE VIRTUAL TABLE documents_fts USING fts5(
    title,
    doc_type,
    issuer,
    raw_ocr_text,
    user_notes,
    metadata_json,
    content='documents',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'                  -- Switch/add 'trigram' for CJK/Thai (see §3.3)
);

-- Mandatory FTS5 external-content sync triggers (SQLite official pattern)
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

-- Vector index (sqlite-vec): choose dim matching embedding model (e.g., 256/384/768; cosine or l2)
-- Note: float[256] or int8[768] keeps 10k docs well under ~10 MB (see mobile-and-search-stack.md).
CREATE VIRTUAL TABLE documents_vec USING vec0(
    document_id INTEGER PRIMARY KEY,
    embedding   FLOAT[256] distance_metric=cosine
);
```

- **Important FTS5 caveat:** External-content tables **never** auto-sync — any bulk import/migration or trigger bug causes silent drift. Run `INSERT INTO documents_fts(documents_fts) VALUES ('integrity-check');` during backup verification or diagnostics, and keep `INSERT INTO documents_fts(documents_fts) VALUES ('rebuild');` as a recovery action. Source: [SQLite FTS5 docs](https://www.sqlite.org/fts5.html).
- **Important `documents_vec` caveat:** `ON DELETE CASCADE` does **not** trigger virtual tables! Delete the matching `documents_vec` row explicitly in the same transaction when deleting a `documents` row. Also keep `documents_vec` synchronized outside `documents` triggers if your driver requires binary blob binding from app code.

### 3.3 Structured Filters (`json_extract` / Generated Columns) & FTS5 Tokenizers

- **Generated columns:** SQLite supports `VIRTUAL` (computed on read, zero extra disk; an index on it acts as an expression index) and `STORED` (persisted on write, faster reads). Use `VIRTUAL` + partial index for sparse doc-type-specific keys (`invoice_number`, `policy_number`, `expiry_date`) to avoid bloating the main table. Source: [SQLite Generated Columns](https://www.sqlite.org/gencol.html).
- **FTS5 tokenizer choice:** Default `unicode61` handles Latin and space-delimited scripts (including Devanagari/Hindi), whereas spaceless scripts (CJK, Thai) need `trigram` (3-character minimum for indexed substring queries). Details and storage math live in [`mobile-and-search-stack.md`](./mobile-and-search-stack.md#2-embedded-search--local-database-options).

### 3.4 Hybrid Search Query Sketch (RRF)

Combine BM25 keyword ranking (`documents_fts`), cosine k-NN (`documents_vec`), and structured SQL filters via **Reciprocal Rank Fusion (RRF)**:

```sql
WITH filtered AS (
    SELECT id FROM documents
    WHERE (:doc_type IS NULL OR doc_type = :doc_type)
      AND (:date_from IS NULL OR doc_date >= :date_from)
),
fts_hits AS (
    SELECT f.rowid AS id,
           row_number() OVER (ORDER BY bm25(documents_fts)) AS r_fts
    FROM documents_fts f
    JOIN filtered fl ON fl.id = f.rowid
    WHERE documents_fts MATCH :fts_query
    LIMIT 50
),
vec_hits AS (
    SELECT v.document_id AS id,
           row_number() OVER (ORDER BY v.distance) AS r_vec
    FROM documents_vec v
    JOIN filtered fl ON fl.id = v.document_id
    WHERE v.embedding MATCH :query_vec AND k = 50
)
SELECT d.id, d.uuid, d.title, d.doc_type, d.doc_date, d.issuer,
       COALESCE(1.0 / (60 + f.r_fts), 0.0) + COALESCE(1.0 / (60 + v.r_vec), 0.0) AS rrf_score
FROM documents d
LEFT JOIN fts_hits f ON f.id = d.id
LEFT JOIN vec_hits v ON v.id = d.id
WHERE f.id IS NOT NULL OR v.id IS NOT NULL
ORDER BY rrf_score DESC
LIMIT 20;
```

*(Verify `JOIN` performance with `vec0` on your target `sqlite-vec` version: pre-v1 releases may optimize `WHERE v.embedding MATCH ? AND k = ?` differently when joined against a CTE — benchmark both forms at 10k docs.)*

### 3.5 Schema Evolution & Non-Destructive Re-Indexing

Every `documents` row tracks `schema_version`, `extraction_model_id`, `prompt_version`, and `embedding_model_id`:
- **Upgrading an embedding model:** Enqueue `'embed'` jobs where `embedding_model_id != :target_model` (no Photo re-upload needed if `raw_ocr_text` + metadata already exist). Build a shadow `documents_vec_v2` table if dimensions change, then swap atomically on completion.
- **Upgrading an extraction model/prompt:** Enqueue `'reextract'` jobs selectively (either opt-in by user or for `status='needs_review'` / old `prompt_version`). **Never overwrite** any row in `extracted_fields` where `user_overridden = 1` (and preserve `title` / `user_notes` edited by the user); surface new AI suggestions as diff/review hints instead.

---

## Pillar 4 — AI Extraction Architecture, Structured Outputs & Offline Queue

### 4.1 Structured Output Constraints (Verified Primary Docs)

| Constraint | Gemini API (Interactions API, May 2026+) | OpenAI API (`strict: true` JSON Schema) |
| :--- | :--- | :--- |
| **Envelope Syntax** | `response_format: { "type": "text", "mime_type": "application/json", "schema": {...} }` *(legacy `response_mime_type` removed in Interactions API rev `2026-05-20`)* | `response_format: { "type": "json_schema", "json_schema": { "strict": true, "schema": {...} } }` |
| **`additionalProperties`** | Optional boolean or schema (set `false` for consistency across providers). | **Mandatory `false`** on **every** object schema (HTTP 400 otherwise). |
| **`required` & Optional Fields** | Standard JSON Schema `required` subset; nullable via type array `["string", "null"]`. | **Every** property must appear in `required`; represent optional/missing fields as **nullable unions** (`["string", "null"]`), **never** OpenAPI `"nullable": true`. |
| **Supported Keywords** | `string`, `number`, `integer`, `boolean`, `object`, `array`, `null`, `title`, `description`, `enum`, `format` (`date`, `date-time`, `time`), `minimum`/`maximum`, `items`, `prefixItems`, `minItems`/`maxItems`, recursive `$ref`. | Strict JSON Schema subset (keep schemas flat and explicit). |
| **Ignored / Unenforced Constraints** *(validate in app code!)* | `minProperties`, `maxProperties`, `minLength`, `maxLength`, `uniqueItems`, `contains`, `minContains`, `maxContains` are **not enforced** during constrained decoding. | Validate business rules (ISO date parsing, currency codes, positive amounts, regex formats) client-side regardless of schema compliance. |
| **Primary Source** | Gemini MCP `gemini-api-guides/structured-output.md` & `interactions-breaking-changes-may-2026.md` | [OpenAI Structured Outputs guide](https://platform.openai.com/docs/guides/structured-outputs) |

**Doc Vault extraction schema guardrails (anti-hallucination):**
1. Make every uncertain field **nullable** (`["string", "null"]`, `["integer", "null"]`) and instruct the model to return `null` rather than guessing faded dates/totals.
2. Always return **`raw_ocr_text`** (or full transcription) alongside structured fields — so keyword FTS5 search still finds rare words, prescription drug names, or serial numbers that didn't fit the schema.
3. Represent money in **minor integer units** (`amount_minor_units`, e.g., `149950` for ₹1,499.50) paired with ISO-4217 `currency` — validate/round deterministically on device.
4. Bound or disable reasoning/thinking tokens for simple extraction (see cost trap warning in [`vision-extraction-options.md`](./vision-extraction-options.md#5-key-caveats--architectural-takeaways)).
5. Never trust raw LLM self-reported confidence scores as calibrated probabilities; combine heuristics (nullable required field missing, invalid date/amount format, OCR discrepancy) to set `status = 'needs_review'`.

### 4.2 Three-Stage Asynchronous Pipeline

```text
STAGE 1 — Instant Local Save (synchronous / <300 ms perceived, 100% offline)
  Capture/Import Photo -> EXIF normalize -> SHA-256 -> Generate thumbnail -> AES-GCM encrypt -> Rename into Vault
  -> Insert documents(status='pending') + document_photos + processing_jobs(state='queued')
  -> User immediately sees the Photo in their Vault! Never block capture on network or AI.

STAGE 2 — Durable Background Processing (foreground drain + OS scheduler)
  Pick queued job -> Set state='running'
  -> (Optional) On-device OCR immediately updates raw_ocr_text + FTS5 (instant offline keyword search!)
  -> Build stripped, resized outbound copy (if cloud) OR invoke on-device LiteRT-LM
  -> Validate JSON strictly against local Zod / Dart / Kotlin schema
  -> Write documents + extracted_fields (skipping user_overridden=1) + documents_vec
  -> Set status='ready' (or 'needs_review' if key fields missing/ambiguous) and job state='succeeded'
  -> Delete outbound staging temp copy immediately.

STAGE 3 — Human Review & Edit
  User reviews/corrects fields -> Sets source='user', user_overridden=1, user_verified_at_ms
  -> Re-runs FTS5 update automatically via trigger; re-embeds doc text asynchronously if title/notes changed.
```

### 4.3 Offline Durability & OS Background Execution Limits

| Platform | Scheduler | Key Mechanics & Caveats |
| :--- | :--- | :--- |
| **Android** | **`WorkManager`** (`expo-background-task` / Flutter `workmanager`) | • Set `Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED)` for cloud extraction jobs.<br>• Default backoff is `EXPONENTIAL` when returning `Result.retry()`. Backoff still waits for constraints (`CONNECTED`) to be re-satisfied.<br>• **Expedited work** (`setExpedited()` + `OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST`) bypasses typical Doze delays for user-initiated captures, subject to OS quotas.<br>• **OEM task killers:** Aggressive OEM battery managers may stall standard background jobs until the user reopens the app. Source: [Android WorkManager docs](https://developer.android.com/topic/libraries/architecture/workmanager) |
| **iOS** | **`BGTaskScheduler`** (`BGProcessingTask` / `BGAppRefreshTask`) | • Strictly **OS-controlled** opportunistic scheduling (no guaranteed execution time; `BGProcessingTask` often waits for charging/idle overnight).<br>• Frequently triggers a **cold launch** from terminated state — DB key init, relative path resolution, and job runner must work headlessly.<br>• Requires **`NSFileProtectionCompleteUntilFirstUserAuthentication`** (see §2.2) because tasks commonly run while the screen is locked.<br>• Source: [Apple `BGTaskScheduler` / `BGProcessingTask`](https://developer.apple.com/documentation/backgroundtasks/bgprocessingtask) |

**Design consequence:** **Foreground queue draining inside the app is mandatory** on both platforms (especially iOS). Treat `WorkManager` / `BGProcessingTask` as an opportunistic *bonus* accelerator — always start draining pending `processing_jobs` whenever the app becomes active and connectivity returns, with idempotency keys (`idempotency_key`) so duplicate runs are harmless.

### 4.4 Extraction Architecture Options Summary

*Full cost/token/accuracy comparison lives in [`vision-extraction-options.md`](./vision-extraction-options.md).*

| Architecture | Best Fit | Privacy Trade-off | Core Operational Risk |
| :--- | :--- | :--- | :--- |
| **Direct Cloud VLM (Paid/ZDR)** | Highest accuracy on messy receipts, multi-column bills, handwritten prescriptions & Devanagari | Raw (EXIF-stripped) Photo leaves device; requires **paid/ZDR no-training tier** | Cost creep if thinking tokens/high resolution aren't capped |
| **Hybrid: On-Device OCR + Cheap Text LLM** | Privacy-sensitive MVP; instant offline FTS5 search before network exists | Raw Photo **stays 100% on-device**; extracted text (still PII!) goes to paid/ZDR LLM | Layout loss in plain line dumps hurts table/total pairing |
| **100% On-Device (`LiteRT-LM` Gemma 4 E2B/E4B)** | Maximum privacy / offline-first opt-in pack (~2.58–3.66 GB download) | **Nothing leaves device** | Download friction, RAM/thermal/Jetsam risk, weaker dense Devanagari accuracy |

---

## Pillar 5 — Privacy, Encryption, Key Management & Backup/Export

### 5.1 Hardware-Backed Key Hierarchy

Never derive the SQLCipher or Photo encryption key solely from a short 4–6 digit PIN (offline brute force takes milliseconds), and never hardcode or store keys in plaintext files/`SharedPreferences`/`UserDefaults`.

1. **Data Encryption Keys (DEKs):** Generate random 256-bit cryptographically secure keys (e.g., `vault_db_key` for SQLCipher, `media_dek` for AES-256-GCM Photos — or separate per-version DEKs for rotation).
2. **Key Encryption Key (KEK):** Store/wrap DEKs inside the platform hardware-backed keystore:
   - **Android:** **Android Keystore** with `KeyGenParameterSpec`, preferring **`setIsStrongBoxBacked(true)`** where supported (graceful fallback to TEE when StrongBox isn't present — catch `StrongBoxUnavailableException`). Optionally enforce `setUnlockedDeviceRequired(true)` and/or `setUserAuthenticationRequired(true)` (note trade-off: authentication-bound keys block unattended `WorkManager` background jobs while locked!). Source: [Android Keystore system](https://developer.android.com/privacy-and-security/keystore).
   - **iOS:** **Keychain** (backed by **Secure Enclave** for asymmetric wrapping keys via `kSecAttrTokenIDSecureEnclave`) using **`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`** (required if `BGProcessingTask` needs the DB key while locked) or **`kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly`** (strictest, foreground-only; **never** sync Vault DEKs to iCloud Keychain unintentionally without explicit user opt-in). Source: [Apple Keychain accessibility attributes](https://developer.apple.com/documentation/security/ksecattraccessible).
3. **SQLCipher Key Formatting:** Supply raw 256-bit random keys as a **64-character hex literal** (`PRAGMA key = "x'...'"`) to avoid PBKDF2 overhead on an already high-entropy random key and prevent binary-string encoding bugs. Source: [SQLCipher raw keys](https://www.zetetic.net/sqlcipher/sqlcipher-api/#key).

### 5.2 App Lock & Visual Privacy

| Control | Android | iOS |
| :--- | :--- | :--- |
| **Biometric App Lock** | **`BiometricPrompt`** paired with a **`CryptoObject`** (wrapping a Keystore `Cipher`) so authentication cryptographically gates unlocking rather than acting as a bypassable UI boolean. Source: [Android `BiometricPrompt`](https://developer.android.com/identity/sign-in/biometric-auth) | **`LocalAuthentication` (`LAContext`)** + Keychain **`SecAccessControlCreateWithFlags`** with **`.biometryCurrentSet`** (`kSecAccessControlBiometryCurrentSet`), which automatically invalidates protected items if a new fingerprint/face is enrolled. Source: [Apple `SecAccessControlCreateFlags`](https://developer.apple.com/documentation/security/secaccesscontrolcreateflags/biometrycurrentset) |
| **Screenshot / Recents Protection** | `window.setFlags(FLAG_SECURE, FLAG_SECURE)` — blocks screenshots, screen recording, non-secure external displays, and blanks the Recents switcher thumbnail. Source: [Android `WindowManager.LayoutParams.FLAG_SECURE`](https://developer.android.com/reference/android/view/WindowManager.LayoutParams#FLAG_SECURE) | Intercept `scenePhase` (`.inactive`/`.background`) or `applicationWillResignActive` to overlay a **privacy blur/lock shield** before iOS captures the App Switcher snapshot. *(Note: iOS does not expose a global system-wide screenshot block API equivalent to Android's `FLAG_SECURE` for static images.)* |

### 5.3 Encrypted Export & Portable Backup Archive

Because Keystore/Keychain keys are device-bound (`ThisDeviceOnly`) and OS cloud backups are excluded (or capped at 25 MB on Android), **a local-only encrypted Vault risks permanent, unrecoverable data loss if the phone is lost, broken, or factory-reset.**

Define a self-contained, user-controlled encrypted backup archive (`.docvault`, e.g., ZIP/tar exported via OS share sheet / Files / user's Drive or iCloud):
1. **Atomic DB Snapshot:** Export a clean, consistent SQLite snapshot using **`VACUUM INTO 'snapshot.db'`** (or **`ATTACH` + `sqlcipher_export()`** to re-key the snapshot with the export key — never copy a live WAL database file directly). Ensure no active write transaction is open during `VACUUM INTO`. Sources: [SQLite `VACUUM INTO`](https://www.sqlite.org/lang_vacuum.html#vacuuminto), [SQLCipher `sqlcipher_export()`](https://www.zetetic.net/sqlcipher/sqlcipher-api/#sqlcipher_export).
2. **Archive Contents:**
   - `manifest.json` (archive format version, app schema version, creation timestamp, document/photo counts, KDF algorithm & parameters, salt, wrapped export DEK, per-file SHA-256 checksums).
   - `vault.db.enc` (consistent DB snapshot encrypted under export DEK; optionally drop rebuildable `documents_fts` shadow/cache bloat only if restore runs `rebuild`).
   - `media/...enc` and `thumbs/...enc` (re-encrypted under the export DEK — never reuse the device-bound DEK inside portable backups!).
3. **Passphrase Key Derivation (OWASP minimum baselines):**
   - **Preferred — Argon2id:** memory **`m = 19 MiB` (19,456 KiB)**, iterations **`t = 2`**, parallelism **`p = 1`** (with a fresh 16-byte random salt per archive).
   - **Fallback — scrypt:** **`N = 2^17` (131,072)**, **`r = 8`**, **`p = 1`**.
   - Source: [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).

### 5.4 OWASP MASVS Alignment

| Control | How Doc Vault Satisfies It | Primary Source |
| :--- | :--- | :--- |
| **MASVS-STORAGE** | All Photos/DB encrypted in app-private no-backup storage; no plaintext temp leftovers; explicit `data_extraction_rules.xml` & `isExcludedFromBackup = true`; `FLAG_SECURE` / switcher blur prevents UI leakage. | [OWASP MASVS-STORAGE](https://mas.owasp.org/MASVS/05-MASVS-STORAGE/) |
| **MASVS-CRYPTO** | AES-256-GCM (unique 96-bit IV + AAD) & SQLCipher 4; random 256-bit DEKs stored in hardware-backed Android Keystore (StrongBox) / iOS Keychain (Secure Enclave) — avoiding **MASWE-0003** (keys outside keystore) and **MASWE-0016** (unrestricted key access). | [OWASP MASVS-CRYPTO](https://mas.owasp.org/MASVS/06-MASVS-CRYPTO/), [MASWE-0003](https://mas.owasp.org/MASWE/MASVS-CRYPTO/MASWE-0003/), [MASWE-0016](https://mas.owasp.org/MASWE/MASVS-CRYPTO/MASWE-0016/) |
| **MASVS-PRIVACY** | Zero `READ_MEDIA_IMAGES` broad permission (Photo Picker / `PHPicker`); EXIF GPS stripping before outbound API calls; explicit user disclosure before sending any Photo/OCR text off-device; no free-tier training endpoints. | [OWASP MASVS-PRIVACY](https://mas.owasp.org/MASVS/12-MASVS-PRIVACY/) |

### 5.5 Outbound API Privacy Posture

Cross-referencing [`vision-extraction-options.md`](./vision-extraction-options.md) and [`mobile-and-search-stack.md`](./mobile-and-search-stack.md):
- **Never use Gemini API Free Tier** (`gemini-*` or `gemma-4-*` unpaid tier) for real user documents — Unpaid Services permit training and human review outside EEA/CH/UK.
- Prefer **Paid Tier / ZDR** providers (e.g., Gemini paid tier, OpenRouter `provider.zdr: true`, DeepInfra no-retention, OpenAI enterprise ZDR) or keep raw Photos 100% on-device via Hybrid OCR or LiteRT-LM.

---

## Pillar 6 — Recommended MVP Reference Architecture & Open Verification Items

### 6.1 End-to-End Architecture Diagram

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
        D3["Extraction Engine (Cloud Paid/ZDR VLM or LiteRT-LM)"]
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

### 6.2 Recommended MVP Defaults & Phased Build Checklist

1. **MVP Phase 1 — Bulletproof Local Vault (Zero Cloud Dependency):**
   - [ ] Relative-key encrypted media store (`getNoBackupFilesDir()` / `Application Support` + `isExcludedFromBackup = true`) + Android `data_extraction_rules.xml`.
   - [ ] Two-phase write, tombstone `media_deletions`, and startup orphan sweep.
   - [ ] SQLCipher / `SQLite3MultipleCiphers` with `WAL`, `foreign_keys = ON`, `busy_timeout`, `documents` / `document_photos` / `extracted_fields` / `processing_jobs` / `documents_fts` + triggers.
   - [ ] Native scanners (`scanDocumentAsync` or `google_mlkit_document_scanner` / `cunning_document_scanner`) + Photo Picker / `PHPickerViewController` + iOS Share Extension courier.
   - [ ] `BiometricPrompt`/`CryptoObject` + `FLAG_SECURE` (Android) and `LAContext` + `.biometryCurrentSet` + switcher privacy blur (iOS).
2. **MVP Phase 2 — Search & Extraction Pipeline:**
   - [ ] Immediate on-device OCR (`ML Kit v2` / `Apple Vision iOS 18+` / `PP-OCRv5`) feeding `raw_ocr_text` → instant offline FTS5 search.
   - [ ] Paid/ZDR structured extraction (see [`vision-extraction-options.md`](./vision-extraction-options.md)) with EXIF GPS stripped, strict nullable JSON schema, and client-side validation.
   - [ ] Foreground queue drain + `WorkManager` (`NetworkType.CONNECTED`, exponential backoff) + `BGProcessingTask` (`NSFileProtectionCompleteUntilFirstUserAuthentication`).
   - [ ] Add `documents_vec` (`sqlite-vec`, 256-dim or `int8` quantized — see [`mobile-and-search-stack.md`](./mobile-and-search-stack.md)) + RRF hybrid search.
3. **MVP Phase 3 — Resilience & Polish:**
   - [ ] Encrypted `.docvault` export/import archive (`VACUUM INTO` / `sqlcipher_export()` + Argon2id passphrase KDF) with FTS5 `integrity-check` after restore.
   - [ ] Near-duplicate perceptual hash warning + non-destructive model-upgrade re-indexing (`user_overridden` respected).

### 6.3 Open Unknowns & Required Device Benchmarks

The following items are **unknown** from primary documentation alone and must be validated on physical mid-range Android (e.g., 4–6 GB RAM) and iOS devices before production rollout:

1. **Android 16 KB page-size alignment:** Verify exact current native `.so` alignment for chosen SQLCipher (`expo-sqlite` `useSQLCipher` / `op-sqlite` / `SQLite3MultipleCiphers`), `sqlite-vec`, and `LiteRT-LM` binaries (Play Store requirement for Android 15+ devices).
2. **`sqlite-vec` query latency & `JOIN` planning:** Measure brute-force KNN latency at **10k and 50k rows** (`FLOAT[256]` vs `int8[768]`) when joined with structured filters and FTS5 CTEs inside an encrypted SQLCipher database.
3. **On-device OCR & VLM Devanagari/handwriting accuracy:** Benchmark ML Kit v2, Apple Vision (iOS 18+ `hi-IN`), PP-OCRv5, and `gemini-3.1-flash-lite` / `gemma-4-26b-a4b-it` / `gpt-5-nano` on real messy receipts, tilted cards, and handwritten prescriptions.
4. **Perceptual hash threshold:** Tune dHash/pHash Hamming distance cutoffs against re-photographed/cropped/WhatsApp-compressed document pairs to avoid false-positive duplicate warnings on similar-looking bills from the same vendor.
5. **Memory profile of media decrypt + Share Extension:** Measure peak RSS during (a) 10-page document Capture, (b) Share Extension handing off 5 high-res photos under the ~120 MB iOS ceiling, and (c) scrolling a 100-item grid of encrypted thumbnails (in-memory decrypt vs cached temp file).
6. **OEM background execution behavior:** Test `WorkManager` expedited/retry reliability on aggressive OEM ROMs (Xiaomi/MIUI, Samsung One UI, OnePlus/ColorOS) and confirm UX clearly communicates pending items when background work is deferred.

---

## Sources

- **Capture & Scanners:** [ML Kit Document Scanner Overview](https://developers.google.com/ml-kit/vision/document-scanner), [ML Kit Android Guide](https://developers.google.com/ml-kit/vision/document-scanner/android), [ML Kit `GmsDocumentScanningResult`](https://developers.google.com/android/reference/com/google/mlkit/vision/documentscanner/GmsDocumentScanningResult), [Apple `VNDocumentCameraViewController`](https://developer.apple.com/documentation/visionkit/vndocumentcameraviewcontroller), [Expo Camera docs](https://docs.expo.dev/versions/latest/sdk/camera/), [`react-native-document-scanner-plugin` (npm)](https://www.npmjs.com/package/react-native-document-scanner-plugin), [`google_mlkit_document_scanner` (pub.dev)](https://pub.dev/packages/google_mlkit_document_scanner), [`cunning_document_scanner` (pub.dev)](https://pub.dev/packages/cunning_document_scanner).
- **Import, Share Sheets & EXIF:** [Android Photo Picker](https://developer.android.com/training/data-storage/shared/photopicker), [Google Play Photo & Video Policy](https://support.google.com/googleplay/android-developer/answer/14115180), [Android Receiving Simple Data (`ACTION_SEND`)](https://developer.android.com/training/sharing/receive), [AndroidX `ExifInterface`](https://developer.android.com/reference/androidx/exifinterface/media/ExifInterface), [Apple `NSItemProvider.loadFileRepresentation`](https://developer.apple.com/documentation/foundation/nsitemprovider/2888326-loadfilerepresentation), [Apple App Extension Keys (`NSExtensionActivationRule`)](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/AppExtensionKeys.html), [Apple `PHAsset`](https://developer.apple.com/documentation/photokit/phasset), [Apple `isNetworkAccessAllowed`](https://developer.apple.com/documentation/photokit/phimagerequestoptions/1616964-isnetworkaccessallowed).
- **Storage, Backups & Data Protection:** [Android Data & File Storage](https://developer.android.com/training/data-storage), [Android Auto Backup](https://developer.android.com/guide/topics/data/autobackup), [Android 12 Backup & D2D Changes](https://developer.android.com/about/versions/12/backup-restore), [Apple File System Basics](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/FileSystemOverview/FileSystemOverview.html), [Apple Data Protection Classes](https://support.apple.com/guide/security/data-protection-classes-secb010e978a/web), [Apple `FileProtectionType`](https://developer.apple.com/documentation/foundation/fileprotectiontype).
- **SQLite, FTS5, `sqlite-vec` & SQLCipher:** [SQLite WAL Mode](https://www.sqlite.org/wal.html), [SQLite Pragmas](https://www.sqlite.org/pragma.html), [SQLite FTS5](https://www.sqlite.org/fts5.html), [SQLite Generated Columns](https://www.sqlite.org/gencol.html), [SQLite `VACUUM INTO`](https://www.sqlite.org/lang_vacuum.html#vacuuminto), [`sqlite-vec` `vec0`](https://alexgarcia.xyz/sqlite-vec/features/vec0.html), [SQLCipher API (`PRAGMA key`, `sqlcipher_export`)](https://www.zetetic.net/sqlcipher/sqlcipher-api/).
- **Structured Outputs, Vision & Background Tasks:** Gemini API official guides via `gemini-api-docs` MCP (`gemini-api-guides/structured-output.md`, `gemini-api-guides/media-resolution.md`, `gemini-api-guides/interactions-breaking-changes-may-2026.md`), [OpenAI Structured Outputs](https://platform.openai.com/docs/guides/structured-outputs), [OpenAI Images & Vision](https://platform.openai.com/docs/guides/images-vision), [Android `WorkManager`](https://developer.android.com/topic/libraries/architecture/workmanager), [Apple `BGProcessingTask`](https://developer.apple.com/documentation/backgroundtasks/bgprocessingtask).
- **Security, Crypto & Standards:** [NIST SP 800-38D (GCM)](https://csrc.nist.gov/publications/detail/sp/800-38d/final), [Android Keystore System](https://developer.android.com/privacy-and-security/keystore), [Android `BiometricPrompt`](https://developer.android.com/identity/sign-in/biometric-auth), [Android `FLAG_SECURE`](https://developer.android.com/reference/android/view/WindowManager.LayoutParams#FLAG_SECURE), [Apple `kSecAttrAccessible`](https://developer.apple.com/documentation/security/ksecattraccessible), [Apple `biometryCurrentSet`](https://developer.apple.com/documentation/security/secaccesscontrolcreateflags/biometrycurrentset), [OWASP Password Storage Cheat Sheet (Argon2id / scrypt)](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html), [OWASP MASVS-STORAGE](https://mas.owasp.org/MASVS/05-MASVS-STORAGE/), [OWASP MASVS-CRYPTO](https://mas.owasp.org/MASVS/06-MASVS-CRYPTO/), [OWASP MASVS-PRIVACY](https://mas.owasp.org/MASVS/12-MASVS-PRIVACY/), [MASWE-0003](https://mas.owasp.org/MASWE/MASVS-CRYPTO/MASWE-0003/), [MASWE-0016](https://mas.owasp.org/MASWE/MASVS-CRYPTO/MASWE-0016/).
