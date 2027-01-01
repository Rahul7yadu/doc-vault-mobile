---
status: proposed
---

# Copy-on-ingest into no-backup app storage with relative Vault keys

Store every **Photo** inside the app's private, non-backed-up sandbox using **relative Vault keys** (`media/<doc_uuid>/<photo_uuid>.enc` and `thumbs/<doc_uuid>/<photo_uuid>.thumb.enc`) resolved against a runtime `VAULT_ROOT`, never absolute paths or external gallery URIs. Pair filesystem writes with a two-phase ingest protocol (`.tmp` → fsync/atomic rename → DB commit), a durable `media_deletions` tombstone table, and a periodic startup orphan sweep because SQLite transactions cannot span POSIX file operations.

## Considered Options

- **Store Android `content://` URIs / iOS `PHAsset.localIdentifier` directly:** Rejected. Android grants expire (persistable grants cap at 5,000), ML Kit Document Scanner returns evictable cache URIs, and iOS `localIdentifier` is device-local, breaks when the user deletes from Photos, and fails offline with iCloud "Optimize Storage". Optional `source_external_uri` may be kept solely as non-authoritative provenance.
- **Store absolute file paths in SQLite:** Rejected. iOS sandbox container UUIDs change across reinstalls, OS updates, and restores, silently breaking every link.
- **Content-addressed storage (`objects/<sha256_prefix>/<sha256>.enc`):** Deferred. Automatically deduplicates disk bytes across Documents, but requires ref-counting before deleting blobs; UUID-keyed paths are simpler and safer for MVP ownership, while `document_photos.sha256` still handles exact duplicate warnings.

## Consequences

- Android stores blobs and thumbnails under `Context.getNoBackupFilesDir()` (avoiding the 25 MB Auto Backup quota) with explicit `data_extraction_rules.xml` excluding both `<cloud-backup>` and `<device-transfer>`.
- iOS stores blobs and thumbnails under `Library/Application Support/` with `URLResourceValues.isExcludedFromBackup = true`.
- Duplicating Photos into the Vault increases local storage usage (~3–10 GB at 10,000 Documents at 300 KB–1 MB each); mitigate by capping archival Photos at ≤2048 px (q80–85 JPEG/WebP) and storing small 320–480 px encrypted thumbnails separately.
- Crash recovery relies on the `media_deletions` queue and startup orphan sweep (with a 5-minute mtime grace window so in-flight ingests are never deleted).
