import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { zipSync, unzipSync } from 'fflate';
import { exportVaultArchive, restoreVaultArchive } from '../src/storage/backup.ts';
import { MediaVault } from '../src/storage/mediaVault.ts';
import { VaultRepository } from '../src/db/repository.ts';
import { HybridSearchEngine } from '../src/db/search.ts';
import { sha256Hex } from '../src/crypto/hash.ts';
import { utf8ToBytes } from '../src/crypto/bytes.ts';
import {
  createTempDir,
  createTestKeyRing,
  NodeFsAdapter,
  NodeSqliteAdapter,
} from './helpers/nodeAdapters.ts';

const FAST_TEST_KDF = {
  algorithm: 'argon2id' as const,
  m: 4096,
  t: 1,
  p: 1,
  dkLen: 32,
};

const dirsToClean: string[] = [];

afterEach(async () => {
  while (dirsToClean.length) {
    await fs.rm(dirsToClean.pop()!, { recursive: true, force: true });
  }
});

describe('Portable .docvault encrypted export & restore', () => {
  it('exports via VACUUM INTO, re-encrypts onto a new device DEK, and preserves FTS5 + Photos', async () => {
    // Source device Vault
    const srcDir = await createTempDir('docvault-src-');
    dirsToClean.push(srcDir);
    const srcFs = new NodeFsAdapter(srcDir);
    const srcKeys = createTestKeyRing();
    const srcMedia = new MediaVault(srcFs, srcKeys);
    await srcMedia.ensureLayout();
    const srcDb = new NodeSqliteAdapter(path.join(srcDir, 'vault.db'));
    const srcRepo = new VaultRepository(srcDb);

    const originalPhoto = utf8ToBytes('full-res-warranty-photo-bytes');
    const created = await srcRepo.ingestNewDocument({
      mediaVault: srcMedia,
      photos: [
        {
          plaintextBytes: originalPhoto,
          thumbnailBytes: utf8ToBytes('warranty-thumb'),
          mimeType: 'image/jpeg',
          widthPx: 1200,
          heightPx: 1600,
          byteSize: originalPhoto.length,
          sha256: sha256Hex(originalPhoto),
          role: 'page',
          sourceOrigin: 'capture',
        },
      ],
    });
    await srcRepo.applyExtractionResult({
      documentId: created.documentId,
      modelId: 'test',
      promptVersion: 'v1.0.0',
      payload: {
        title: 'Laptop Warranty',
        doc_type: 'warranty',
        issuer: 'ThinkStore',
        doc_date: '2026-10-05',
        amount_minor_units: 8999900,
        currency: 'INR',
        raw_ocr_text: 'ThinkStore 3 year accidental warranty SN-7788',
        metadata: {
          invoice_number: 'TS-44',
          due_date: null,
          expiry_date: '2029-10-05',
          id_number_last4: null,
          patient_or_holder: null,
          doctor_name: null,
          policy_or_warranty_ref: 'WAR-99',
          serial_number: 'SN-7788',
          summary: '3-year warranty',
          language_codes: ['en'],
          tags: ['warranty', 'laptop'],
        },
      },
    });

    const { archiveBytes, manifest } = await exportVaultArchive({
      db: srcDb,
      fs: srcFs,
      keyRing: srcKeys,
      passphrase: 'correct-horse-battery-staple',
      kdfParams: FAST_TEST_KDF,
    });
    assert.equal(manifest.documentCount, 1);
    assert.equal(manifest.photoCount, 1);
    await srcDb.close();

    // Destination device Vault with a BRAND-NEW key ring
    const dstDir = await createTempDir('docvault-dst-');
    dirsToClean.push(dstDir);
    const dstFs = new NodeFsAdapter(dstDir);
    const dstKeys = createTestKeyRing();
    const dstMedia = new MediaVault(dstFs, dstKeys);
    await dstMedia.ensureLayout();
    let dstDb!: NodeSqliteAdapter;

    // Wrong passphrase must fail cleanly
    await assert.rejects(() =>
      restoreVaultArchive({
        archiveBytes,
        passphrase: 'wrong-passphrase-guess',
        targetFs: dstFs,
        targetKeyRing: dstKeys,
        openAndReplaceDb: async () => {
          throw new Error('should not be called');
        },
      })
    );

    // Tampered archive checksum must fail cleanly
    const unzipped = unzipSync(archiveBytes);
    unzipped['vault.db.enc'] = unzipped['vault.db.enc'].slice();
    unzipped['vault.db.enc'][20] ^= 0xaa;
    const tamperedArchive = zipSync(unzipped, { level: 0 });
    await assert.rejects(
      () =>
        restoreVaultArchive({
          archiveBytes: tamperedArchive,
          passphrase: 'correct-horse-battery-staple',
          targetFs: dstFs,
          targetKeyRing: dstKeys,
          openAndReplaceDb: async () => {
            throw new Error('should not be called');
          },
        }),
      /checksum mismatch/i
    );

    // Valid restore succeeds and re-encrypts photos under dstKeys!
    const summary = await restoreVaultArchive({
      archiveBytes,
      passphrase: 'correct-horse-battery-staple',
      targetFs: dstFs,
      targetKeyRing: dstKeys,
      openAndReplaceDb: async (plainDbBytes) => {
        const dbPath = path.join(dstDir, 'restored.db');
        await fs.writeFile(dbPath, plainDbBytes);
        dstDb = new NodeSqliteAdapter(dbPath);
        return dstDb;
      },
    });
    assert.equal(summary.documentCount, 1);
    assert.equal(summary.photoCount, 1);

    const dstSearch = new HybridSearchEngine(dstDb);
    const hits = await dstSearch.search({ filter: { query: 'ThinkStore SN-7788' } });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].document.title, 'Laptop Warranty');

    const dstRepo = new VaultRepository(dstDb);
    const restoredDoc = (await dstRepo.getDocumentWithPhotos(hits[0].document.id))!;
    const decBytes = await dstMedia.decryptPhoto({
      vaultKey: restoredDoc.photos[0].vault_key,
      docUuid: restoredDoc.uuid,
      photoUuid: restoredDoc.photos[0].uuid,
    });
    assert.deepEqual(decBytes, originalPhoto);

    await dstDb.close();
  });
});
