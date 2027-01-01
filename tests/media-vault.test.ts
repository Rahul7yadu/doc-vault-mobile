import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  MediaVault,
  ORPHAN_GRACE_MS,
  TMP_MAX_AGE_MS,
} from '../src/storage/mediaVault.ts';
import { VaultRepository } from '../src/db/repository.ts';
import { sha256Hex } from '../src/crypto/hash.ts';
import { utf8ToBytes } from '../src/crypto/bytes.ts';
import { joinVaultPath } from '../src/storage/fsAdapter.ts';
import {
  createTempDir,
  createTestKeyRing,
  NodeFsAdapter,
  NodeSqliteAdapter,
} from './helpers/nodeAdapters.ts';

const dirsToClean: string[] = [];

afterEach(async () => {
  while (dirsToClean.length) {
    await fs.rm(dirsToClean.pop()!, { recursive: true, force: true });
  }
});

describe('MediaVault two-phase storage & orphan sweep', () => {
  it('stages, encrypts, decrypts, and rejects unsafe relative Vault keys', async () => {
    const dir = await createTempDir();
    dirsToClean.push(dir);
    const nodeFs = new NodeFsAdapter(dir);
    const keyRing = createTestKeyRing();
    const mediaVault = new MediaVault(nodeFs, keyRing);
    await mediaVault.ensureLayout();

    const plain = utf8ToBytes('original-camera-jpeg');
    const thumb = utf8ToBytes('small-thumb-jpeg');
    const staged = await mediaVault.stageAndEncryptPhoto({
      docUuid: 'doc-12345678',
      photoUuid: 'photo-12345678',
      plaintextBytes: plain,
      thumbnailBytes: thumb,
    });

    assert.equal(staged.vaultKey, 'media/doc-12345678/photo-12345678.enc');
    assert.equal(staged.thumbKey, 'thumbs/doc-12345678/photo-12345678.thumb.enc');

    const decPhoto = await mediaVault.decryptPhoto({
      vaultKey: staged.vaultKey,
      docUuid: staged.docUuid,
      photoUuid: staged.photoUuid,
    });
    const decThumb = await mediaVault.decryptThumbnail({
      thumbKey: staged.thumbKey,
      docUuid: staged.docUuid,
      photoUuid: staged.photoUuid,
    });
    assert.deepEqual(decPhoto, plain);
    assert.deepEqual(decThumb, thumb);

    assert.throws(() => joinVaultPath(nodeFs.vaultRoot, '../escape.enc'));
  });

  it('cleans stale tmp files, respects 5m orphan grace window, and flags missing_media', async () => {
    const dir = await createTempDir();
    dirsToClean.push(dir);
    const nodeFs = new NodeFsAdapter(dir);
    const keyRing = createTestKeyRing();
    const mediaVault = new MediaVault(nodeFs, keyRing);
    await mediaVault.ensureLayout();
    const db = new NodeSqliteAdapter(path.join(dir, 'vault.db'));
    const repo = new VaultRepository(db);

    const b = utf8ToBytes('real-photo');
    const created = await repo.ingestNewDocument({
      mediaVault,
      photos: [
        {
          plaintextBytes: b,
          thumbnailBytes: utf8ToBytes('real-thumb'),
          mimeType: 'image/jpeg',
          widthPx: 800,
          heightPx: 600,
          byteSize: b.length,
          sha256: sha256Hex(b),
          role: 'page',
          sourceOrigin: 'capture',
        },
      ],
    });
    const doc = (await repo.getDocumentWithPhotos(created.documentId))!;

    // Plant a stale tmp file, a fresh unreferenced orphan, and an old unreferenced orphan
    const staleTmp = joinVaultPath(nodeFs.vaultRoot, 'tmp/stale.tmp');
    const freshOrphan = joinVaultPath(nodeFs.vaultRoot, 'media/orph-1111/fresh.enc');
    const oldOrphan = joinVaultPath(nodeFs.vaultRoot, 'media/orph-2222/old.enc');
    await nodeFs.writeBytes(staleTmp, utf8ToBytes('tmp'));
    await nodeFs.writeBytes(freshOrphan, utf8ToBytes('fresh'));
    await nodeFs.writeBytes(oldOrphan, utf8ToBytes('old'));

    // Push mtime back only for staleTmp and oldOrphan
    const now = Date.now();
    const oldTimeSec = (now - TMP_MAX_AGE_MS - 10_000) / 1000;
    const orphanOldSec = (now - ORPHAN_GRACE_MS - 10_000) / 1000;
    await fs.utimes(staleTmp, oldTimeSec, oldTimeSec);
    await fs.utimes(oldOrphan, orphanOldSec, orphanOldSec);

    // Delete the real photo's encrypted file out-of-band to simulate OS corruption
    await nodeFs.deleteIfExists(joinVaultPath(nodeFs.vaultRoot, doc.photos[0].vault_key));

    const report = await mediaVault.runOrphanSweep(db, { nowMs: now });
    assert.equal(report.tmpFilesRemoved, 1);
    assert.equal(report.orphanBlobsRemoved, 1);
    assert.equal(report.missingMediaFlagged, 1);

    // Fresh orphan was spared!
    assert.equal((await nodeFs.stat(freshOrphan)).exists, true);
    assert.equal((await nodeFs.stat(oldOrphan)).exists, false);
    assert.equal((await nodeFs.stat(staleTmp)).exists, false);

    // Row is FLAGGED missing_media, NEVER silently deleted!
    const reloaded = await repo.getDocumentWithPhotos(created.documentId);
    assert.ok(reloaded);
    assert.equal(reloaded.status, 'missing_media');
    assert.equal(reloaded.photos[0].missing_media, 1);

    await db.close();
  });
});
