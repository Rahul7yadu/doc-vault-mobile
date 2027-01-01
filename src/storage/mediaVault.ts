import { generateUuidV4 } from '../crypto/bytes.ts';
import {
  buildMediaAad,
  decryptEnvelope,
  encryptEnvelope,
} from '../crypto/envelope.ts';
import type { VaultKeyRing } from '../crypto/keys.ts';
import type { SqlDatabase } from '../db/sqlAdapter.ts';
import {
  buildMediaVaultKey,
  buildThumbVaultKey,
  joinVaultPath,
  type VaultFilesystem,
} from './fsAdapter.ts';

/**
 * Local encrypted media store implementing ADR-0001:
 * - Relative Vault keys only (`media/<doc_uuid>/<photo_uuid>.enc` & `thumbs/...`)
 * - Two-phase write (`tmp/<uuid>.tmp` -> atomic rename -> DB commit; best-effort cleanup on rollback)
 * - Tombstone deletion queue (`media_deletions`) drained outside SQL transactions
 * - Startup orphan sweep (1h stale tmp purge, 5m mtime grace on unreferenced files,
 *   missing_media flagging for DB rows whose encrypted file disappeared)
 */

export const TMP_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour
export const ORPHAN_GRACE_MS = 5 * 60 * 1000; // 5 minutes

export interface StagedPhotoBlobs {
  docUuid: string;
  photoUuid: string;
  vaultKey: string;
  thumbKey: string;
  encKeyVersion: number;
  encNonce: Uint8Array;
  finalMediaAbsPath: string;
  finalThumbAbsPath: string;
}

export interface OrphanSweepReport {
  tombstonesDrained: number;
  tmpFilesRemoved: number;
  orphanBlobsRemoved: number;
  missingMediaFlagged: number;
}

export class MediaVault {
  private readonly fs: VaultFilesystem;
  private readonly keyRing: VaultKeyRing;

  constructor(fs: VaultFilesystem, keyRing: VaultKeyRing) {
    this.fs = fs;
    this.keyRing = keyRing;
  }

  async ensureLayout(): Promise<void> {
    await this.fs.ensureDir(joinVaultPath(this.fs.vaultRoot, 'tmp'));
    await this.fs.ensureDir(joinVaultPath(this.fs.vaultRoot, 'media'));
    await this.fs.ensureDir(joinVaultPath(this.fs.vaultRoot, 'thumbs'));
    await this.fs.ensureDir(this.fs.tempRoot);
  }

  /**
   * Phase 1 of two-phase ingest: encrypt archival Photo + thumbnail into `.tmp`,
   * then atomically rename into `media/` and `thumbs/`.
   * Caller commits SQLite rows next and calls `rollbackStaged(staged)` if DB commit fails.
   */
  async stageAndEncryptPhoto(params: {
    docUuid: string;
    photoUuid?: string;
    plaintextBytes: Uint8Array;
    thumbnailBytes: Uint8Array;
  }): Promise<StagedPhotoBlobs> {
    const photoUuid = params.photoUuid ?? generateUuidV4();
    const vaultKey = buildMediaVaultKey(params.docUuid, photoUuid);
    const thumbKey = buildThumbVaultKey(params.docUuid, photoUuid);
    const keyId = this.keyRing.activeMediaKeyVersion;
    const key = this.keyRing.getMediaKey(keyId);

    const encMedia = encryptEnvelope({
      plaintext: params.plaintextBytes,
      key,
      keyId,
      aad: buildMediaAad(vaultKey, params.docUuid, photoUuid),
    });

    const encThumb = encryptEnvelope({
      plaintext: params.thumbnailBytes,
      key,
      keyId,
      aad: buildMediaAad(thumbKey, params.docUuid, photoUuid),
    });

    const tmpMediaAbs = joinVaultPath(this.fs.vaultRoot, `tmp/${generateUuidV4()}.tmp`);
    const tmpThumbAbs = joinVaultPath(this.fs.vaultRoot, `tmp/${generateUuidV4()}.tmp`);
    const finalMediaAbs = joinVaultPath(this.fs.vaultRoot, vaultKey);
    const finalThumbAbs = joinVaultPath(this.fs.vaultRoot, thumbKey);

    try {
      await this.fs.writeBytes(tmpMediaAbs, encMedia.bytes);
      await this.fs.writeBytes(tmpThumbAbs, encThumb.bytes);
      await this.fs.moveAtomic(tmpMediaAbs, finalMediaAbs);
      await this.fs.moveAtomic(tmpThumbAbs, finalThumbAbs);
      await this.fs.markProtectedAndNoBackup?.(finalMediaAbs, 'classC');
      await this.fs.markProtectedAndNoBackup?.(finalThumbAbs, 'classC');
    } catch (err) {
      await this.fs.deleteIfExists(tmpMediaAbs);
      await this.fs.deleteIfExists(tmpThumbAbs);
      await this.fs.deleteIfExists(finalMediaAbs);
      await this.fs.deleteIfExists(finalThumbAbs);
      throw err;
    }

    return {
      docUuid: params.docUuid,
      photoUuid,
      vaultKey,
      thumbKey,
      encKeyVersion: keyId,
      encNonce: encMedia.nonce,
      finalMediaAbsPath: finalMediaAbs,
      finalThumbAbsPath: finalThumbAbs,
    };
  }

  /** Best-effort cleanup when DB commit fails after files were renamed into place. */
  async rollbackStaged(staged: StagedPhotoBlobs[]): Promise<void> {
    for (const item of staged) {
      await this.fs.deleteIfExists(item.finalMediaAbsPath);
      await this.fs.deleteIfExists(item.finalThumbAbsPath);
    }
  }

  async decryptPhoto(params: {
    vaultKey: string;
    docUuid: string;
    photoUuid: string;
  }): Promise<Uint8Array> {
    const absPath = joinVaultPath(this.fs.vaultRoot, params.vaultKey);
    const envelope = await this.fs.readBytes(absPath);
    const aad = buildMediaAad(params.vaultKey, params.docUuid, params.photoUuid);
    return decryptEnvelope({
      envelope,
      key: (keyId) => this.keyRing.getMediaKey(keyId),
      aad,
    });
  }

  async decryptThumbnail(params: {
    thumbKey: string;
    docUuid: string;
    photoUuid: string;
  }): Promise<Uint8Array> {
    return this.decryptPhoto({
      vaultKey: params.thumbKey,
      docUuid: params.docUuid,
      photoUuid: params.photoUuid,
    });
  }

  /**
   * Unconditionally purges temporary viewer/outbound staging directory
   * (called on app launch and background transition).
   */
  async purgeTempDirectory(): Promise<number> {
    const files = await this.fs.listFilesRecursive(this.fs.tempRoot);
    let removed = 0;
    for (const rel of files) {
      await this.fs.deleteIfExists(joinVaultPath(this.fs.tempRoot, rel));
      removed++;
    }
    return removed;
  }

  /**
   * Drains durable `media_deletions` tombstone queue outside the deleting transaction.
   * Silently ignores ENOENT so retries after crashes are idempotent.
   */
  async drainTombstones(db: SqlDatabase): Promise<number> {
    const rows = await db.getAll<{ vault_key: string }>(
      'SELECT vault_key FROM media_deletions ORDER BY queued_at_ms ASC'
    );
    let drained = 0;
    for (const row of rows) {
      const absPath = joinVaultPath(this.fs.vaultRoot, row.vault_key);
      await this.fs.deleteIfExists(absPath);
      await db.run('DELETE FROM media_deletions WHERE vault_key = ?', [row.vault_key]);
      drained++;
    }
    return drained;
  }

  /**
   * Periodic / startup orphan garbage collection (ADR-0001):
   * 1. Drain pending `media_deletions` tombstones.
   * 2. Remove stale `tmp/` files older than 1 hour.
   * 3. Remove unreferenced files under `media/` and `thumbs/` older than 5-min mtime grace window.
   * 4. Flag any `document_photos` row missing on disk as `missing_media = 1` (never silently drop!).
   */
  async runOrphanSweep(
    db: SqlDatabase,
    options?: { nowMs?: number }
  ): Promise<OrphanSweepReport> {
    const nowMs = options?.nowMs ?? Date.now();
    const report: OrphanSweepReport = {
      tombstonesDrained: 0,
      tmpFilesRemoved: 0,
      orphanBlobsRemoved: 0,
      missingMediaFlagged: 0,
    };

    // 1. Drain tombstones first
    report.tombstonesDrained = await this.drainTombstones(db);

    // 2. Purge stale tmp files older than 1h
    const tmpDir = joinVaultPath(this.fs.vaultRoot, 'tmp');
    const tmpFiles = await this.fs.listFilesRecursive(tmpDir);
    for (const rel of tmpFiles) {
      const abs = joinVaultPath(tmpDir, rel);
      const info = await this.fs.stat(abs);
      if (info.exists && nowMs - info.mtimeMs > TMP_MAX_AGE_MS) {
        await this.fs.deleteIfExists(abs);
        report.tmpFilesRemoved++;
      }
    }

    // 3. Collect all referenced relative Vault keys
    const photoRows = await db.getAll<{
      id: number;
      document_id: number;
      vault_key: string;
      thumb_key: string;
      missing_media: number;
    }>('SELECT id, document_id, vault_key, thumb_key, missing_media FROM document_photos');

    const referencedKeys = new Set<string>();
    for (const r of photoRows) {
      referencedKeys.add(r.vault_key);
      referencedKeys.add(r.thumb_key);
    }

    // Sweep unreferenced media/ and thumbs/ with 5-minute grace period
    for (const subdir of ['media', 'thumbs'] as const) {
      const baseAbs = joinVaultPath(this.fs.vaultRoot, subdir);
      const files = await this.fs.listFilesRecursive(baseAbs);
      for (const rel of files) {
        const key = `${subdir}/${rel}`;
        if (referencedKeys.has(key)) continue;
        const abs = joinVaultPath(this.fs.vaultRoot, key);
        const info = await this.fs.stat(abs);
        if (info.exists && nowMs - info.mtimeMs > ORPHAN_GRACE_MS) {
          await this.fs.deleteIfExists(abs);
          report.orphanBlobsRemoved++;
        }
      }
    }

    // 4. Check DB rows for missing files and flag (never silently delete!)
    for (const r of photoRows) {
      const mediaInfo = await this.fs.stat(joinVaultPath(this.fs.vaultRoot, r.vault_key));
      const isMissing = !mediaInfo.exists;
      if (isMissing && r.missing_media === 0) {
        await db.run('UPDATE document_photos SET missing_media = 1 WHERE id = ?', [r.id]);
        await db.run(
          "UPDATE documents SET status = 'missing_media', updated_at_ms = ? WHERE id = ? AND status != 'missing_media'",
          [nowMs, r.document_id]
        );
        report.missingMediaFlagged++;
      } else if (!isMissing && r.missing_media === 1) {
        await db.run('UPDATE document_photos SET missing_media = 0 WHERE id = ?', [r.id]);
      }
    }

    return report;
  }
}
