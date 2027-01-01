import { unzipSync, zipSync } from 'fflate';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  generateUuidV4,
  getRandomBytes,
  utf8ToBytes,
  wipeBytes,
} from '../crypto/bytes.ts';
import {
  decryptEnvelope,
  encryptEnvelope,
  KEY_LENGTH,
} from '../crypto/envelope.ts';
import { sha256Hex } from '../crypto/hash.ts';
import {
  deriveKeyFromPassphrase,
  generateKdfSalt,
  OWASP_ARGON2ID_PARAMS,
  type KdfParams,
} from '../crypto/kdf.ts';
import type { VaultKeyRing } from '../crypto/keys.ts';
import { FTS_INTEGRITY_CHECK_SQL, FTS_REBUILD_SQL } from '../db/ddl.ts';
import type { SqlDatabase } from '../db/sqlAdapter.ts';
import { CURRENT_SCHEMA_VERSION } from '../domain/types.ts';
import { joinVaultPath, type VaultFilesystem } from './fsAdapter.ts';

/**
 * Portable encrypted `.docvault` backup archive (ADR-0004, mvp-spec §8.2):
 * 1. Atomic SQLite snapshot via `VACUUM INTO` (never copies a live WAL file directly!).
 * 2. Random 256-bit `export_dek` wrapped by passphrase KDF (Argon2id m=19 MiB, t=2, p=1).
 * 3. `vault.db.enc` + re-encrypted `media/...enc` & `thumbs/...enc` (never reuses device DEKs).
 * 4. `manifest.json` storing format version, schema version, counts, KDF params, salt,
 *    wrapped DEK, and per-file SHA-256 checksums.
 * 5. On restore: verifies every checksum, decrypts & re-encrypts media under destination
 *    device's DEK, and runs FTS5 `integrity-check` (rebuilding if needed).
 */

export const BACKUP_FORMAT_VERSION = 1;
const DB_ARCHIVE_KEY = 'vault.db.enc';
const MANIFEST_KEY = 'manifest.json';

export interface BackupManifest {
  formatVersion: number;
  appSchemaVersion: number;
  createdAtMs: number;
  documentCount: number;
  photoCount: number;
  kdf: KdfParams;
  saltBase64: string;
  wrappedExportDekBase64: string;
  /** Map of archive-relative path -> SHA-256 hex of encrypted archive bytes. */
  checksums: Record<string, string>;
  /** Metadata linking encrypted archive blob paths to their doc/photo UUIDs for AAD re-encryption. */
  photos: Array<{
    docUuid: string;
    photoUuid: string;
    vaultKey: string;
    thumbKey: string;
  }>;
}

export interface RestoreSummary {
  documentCount: number;
  photoCount: number;
  ftsRebuilt: boolean;
}

export async function exportVaultArchive(params: {
  db: SqlDatabase;
  fs: VaultFilesystem;
  keyRing: VaultKeyRing;
  passphrase: string;
  kdfParams?: KdfParams;
}): Promise<{ archiveBytes: Uint8Array; manifest: BackupManifest }> {
  const { db, fs, keyRing, passphrase } = params;
  const kdfParams = params.kdfParams ?? OWASP_ARGON2ID_PARAMS;

  // 1. Atomic SQLite snapshot using VACUUM INTO
  const snapshotAbsPath = joinVaultPath(
    fs.tempRoot,
    `snapshot-${generateUuidV4()}.db`
  );
  await fs.ensureDir(fs.tempRoot);
  await fs.deleteIfExists(snapshotAbsPath);
  // Strip file:// prefix for SQLite VACUUM INTO on mobile if present
  const sqlitePath = snapshotAbsPath.startsWith('file://')
    ? decodeURIComponent(snapshotAbsPath.slice('file://'.length))
    : snapshotAbsPath;
  await db.exec(`VACUUM INTO '${sqlitePath.replace(/'/g, "''")}';`);

  const salt = generateKdfSalt();
  const wrappingKey = await deriveKeyFromPassphrase(passphrase, salt, kdfParams);
  const exportDek = generateExportDek();

  try {
    // Wrap export DEK with passphrase-derived key
    const wrappedDek = encryptEnvelope({
      plaintext: exportDek,
      key: wrappingKey,
      keyId: 1,
      aad: utf8ToBytes('docvault:backup:dek:v1'),
    });

    const entries: Record<string, Uint8Array> = {};
    const checksums: Record<string, string> = {};

    // Encrypt SQLite snapshot
    const snapshotBytes = await fs.readBytes(snapshotAbsPath);
    const encDb = encryptEnvelope({
      plaintext: snapshotBytes,
      key: exportDek,
      keyId: 1,
      aad: utf8ToBytes(DB_ARCHIVE_KEY),
    });
    entries[DB_ARCHIVE_KEY] = encDb.bytes;
    checksums[DB_ARCHIVE_KEY] = sha256Hex(encDb.bytes);

    // Re-encrypt all referenced media & thumbnails under the portable export DEK
    const photoMeta = await db.getAll<{
      doc_uuid: string;
      photo_uuid: string;
      vault_key: string;
      thumb_key: string;
    }>(`
      SELECT d.uuid AS doc_uuid, p.uuid AS photo_uuid, p.vault_key, p.thumb_key
      FROM document_photos p
      JOIN documents d ON d.id = p.document_id
      ORDER BY d.id ASC, p.page_order ASC
    `);

    const docCountRow = await db.getFirst<{ c: number }>(
      'SELECT count(*) AS c FROM documents'
    );

    const manifestPhotos: BackupManifest['photos'] = [];
    for (const pm of photoMeta) {
      for (const relKey of [pm.vault_key, pm.thumb_key]) {
        const abs = joinVaultPath(fs.vaultRoot, relKey);
        const info = await fs.stat(abs);
        if (!info.exists) continue;
        const deviceEnv = await fs.readBytes(abs);
        const plain = decryptEnvelope({
          envelope: deviceEnv,
          key: (kid) => keyRing.getMediaKey(kid),
          aad: utf8ToBytes(`docvault:v1|${relKey}|${pm.doc_uuid}|${pm.photo_uuid}`),
        });
        const reEnc = encryptEnvelope({
          plaintext: plain,
          key: exportDek,
          keyId: 1,
          aad: utf8ToBytes(`docvault:backup:v1|${relKey}|${pm.doc_uuid}|${pm.photo_uuid}`),
        });
        wipeBytes(plain);
        entries[relKey] = reEnc.bytes;
        checksums[relKey] = sha256Hex(reEnc.bytes);
      }
      manifestPhotos.push({
        docUuid: pm.doc_uuid,
        photoUuid: pm.photo_uuid,
        vaultKey: pm.vault_key,
        thumbKey: pm.thumb_key,
      });
    }

    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      appSchemaVersion: CURRENT_SCHEMA_VERSION,
      createdAtMs: Date.now(),
      documentCount: docCountRow?.c ?? 0,
      photoCount: manifestPhotos.length,
      kdf: kdfParams,
      saltBase64: bytesToBase64(salt),
      wrappedExportDekBase64: bytesToBase64(wrappedDek.bytes),
      checksums,
      photos: manifestPhotos,
    };

    entries[MANIFEST_KEY] = utf8ToBytes(JSON.stringify(manifest, null, 2));
    // Store already-encrypted blobs uncompressed (level 0) for speed & low memory
    const archiveBytes = zipSync(entries, { level: 0 });
    return { archiveBytes, manifest };
  } finally {
    wipeBytes(wrappingKey);
    wipeBytes(exportDek);
    await fs.deleteIfExists(snapshotAbsPath);
  }
}

export async function restoreVaultArchive(params: {
  archiveBytes: Uint8Array;
  passphrase: string;
  targetFs: VaultFilesystem;
  targetKeyRing: VaultKeyRing;
  /** Opens the restored SQLite file to verify schema and run FTS5 integrity-check. */
  openAndReplaceDb: (restoredPlaintextDbBytes: Uint8Array) => Promise<SqlDatabase>;
}): Promise<RestoreSummary> {
  const { archiveBytes, passphrase, targetFs, targetKeyRing, openAndReplaceDb } = params;
  const files = unzipSync(archiveBytes);
  const manifestBytes = files[MANIFEST_KEY];
  if (!manifestBytes) {
    throw new Error('Invalid .docvault archive: missing manifest.json');
  }
  const manifest = JSON.parse(bytesToUtf8(manifestBytes)) as BackupManifest;
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error(`Unsupported .docvault format version: ${manifest.formatVersion}`);
  }

  // 1. Verify every SHA-256 checksum BEFORE decrypting or overwriting anything
  for (const [entryKey, expectedHash] of Object.entries(manifest.checksums)) {
    const data = files[entryKey];
    if (!data) {
      throw new Error(`Corrupt .docvault archive: missing entry ${entryKey}`);
    }
    const actualHash = sha256Hex(data);
    if (actualHash !== expectedHash) {
      throw new Error(`Checksum mismatch for ${entryKey} (archive may be tampered or corrupted)`);
    }
  }

  // 2. Derive wrapping key & unwrap export DEK
  const salt = base64ToBytes(manifest.saltBase64);
  const wrappingKey = await deriveKeyFromPassphrase(passphrase, salt, manifest.kdf);
  let exportDek: Uint8Array;
  try {
    exportDek = decryptEnvelope({
      envelope: base64ToBytes(manifest.wrappedExportDekBase64),
      key: wrappingKey,
      aad: utf8ToBytes('docvault:backup:dek:v1'),
    });
  } catch {
    wipeBytes(wrappingKey);
    throw new Error('Wrong backup passphrase or corrupted key envelope.');
  }

  try {
    // 3. Decrypt DB snapshot
    const encDb = files[DB_ARCHIVE_KEY];
    if (!encDb) {
      throw new Error('Invalid .docvault archive: missing vault.db.enc');
    }
    const plainDb = decryptEnvelope({
      envelope: encDb,
      key: exportDek,
      aad: utf8ToBytes(DB_ARCHIVE_KEY),
    });

    // 4. Re-encrypt every media & thumbnail file under destination device's DEK
    await targetFs.ensureDir(joinVaultPath(targetFs.vaultRoot, 'media'));
    await targetFs.ensureDir(joinVaultPath(targetFs.vaultRoot, 'thumbs'));
    const targetKeyId = targetKeyRing.activeMediaKeyVersion;
    const targetKey = targetKeyRing.getMediaKey(targetKeyId);

    for (const pm of manifest.photos) {
      for (const relKey of [pm.vaultKey, pm.thumbKey]) {
        const encBackup = files[relKey];
        if (!encBackup) continue;
        const plain = decryptEnvelope({
          envelope: encBackup,
          key: exportDek,
          aad: utf8ToBytes(`docvault:backup:v1|${relKey}|${pm.docUuid}|${pm.photoUuid}`),
        });
        const deviceEnc = encryptEnvelope({
          plaintext: plain,
          key: targetKey,
          keyId: targetKeyId,
          aad: utf8ToBytes(`docvault:v1|${relKey}|${pm.docUuid}|${pm.photoUuid}`),
        });
        wipeBytes(plain);
        const destAbs = joinVaultPath(targetFs.vaultRoot, relKey);
        await targetFs.writeBytes(destAbs, deviceEnc.bytes);
        await targetFs.markProtectedAndNoBackup?.(destAbs, 'classC');
      }
    }

    // 5. Open restored DB and run FTS5 integrity-check (rebuild on mismatch)
    const db = await openAndReplaceDb(plainDb);
    wipeBytes(plainDb);

    let ftsRebuilt = false;
    try {
      await db.exec(FTS_INTEGRITY_CHECK_SQL);
    } catch {
      await db.exec(FTS_REBUILD_SQL);
      ftsRebuilt = true;
    }

    return {
      documentCount: manifest.documentCount,
      photoCount: manifest.photoCount,
      ftsRebuilt,
    };
  } finally {
    wipeBytes(wrappingKey);
    wipeBytes(exportDek);
  }
}

function generateExportDek(): Uint8Array {
  return getRandomBytes(KEY_LENGTH);
}
