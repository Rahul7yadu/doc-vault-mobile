import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { VaultRepository } from '../src/db/repository.ts';
import { HybridSearchEngine } from '../src/db/search.ts';
import { LocalStubEmbedder } from '../src/extraction/embeddings/localStubEmbed.ts';
import { MediaVault } from '../src/storage/mediaVault.ts';
import { sha256Hex } from '../src/crypto/hash.ts';
import { utf8ToBytes } from '../src/crypto/bytes.ts';
import {
  createTempDir,
  createTestKeyRing,
  NodeFsAdapter,
  NodeSqliteAdapter,
} from './helpers/nodeAdapters.ts';

const dirsToClean: string[] = [];

afterEach(async () => {
  while (dirsToClean.length) {
    const d = dirsToClean.pop()!;
    await fs.rm(d, { recursive: true, force: true });
  }
});

async function setupVault() {
  const dir = await createTempDir();
  dirsToClean.push(dir);
  const nodeFs = new NodeFsAdapter(dir);
  const keyRing = createTestKeyRing();
  const mediaVault = new MediaVault(nodeFs, keyRing);
  await mediaVault.ensureLayout();
  const db = new NodeSqliteAdapter(path.join(dir, 'vault.db'));
  const repo = new VaultRepository(db);
  const search = new HybridSearchEngine(db);
  const embedder = new LocalStubEmbedder();
  return { dir, nodeFs, keyRing, mediaVault, db, repo, search, embedder };
}

describe('VaultRepository + FTS5 + RRF HybridSearchEngine', () => {
  it('stores multi-photo Documents, detects exact/near duplicates, and deletes cleanly', async () => {
    const { db, mediaVault, repo } = await setupVault();
    const front = utf8ToBytes('id-front-bytes');
    const back = utf8ToBytes('id-back-bytes');

    const created = await repo.ingestNewDocument({
      mediaVault,
      initialTitle: 'Health Insurance Card',
      initialDocType: 'id_card',
      photos: [
        {
          plaintextBytes: front,
          thumbnailBytes: utf8ToBytes('t1'),
          mimeType: 'image/jpeg',
          widthPx: 1200,
          heightPx: 800,
          byteSize: front.length,
          sha256: sha256Hex(front),
          perceptualHash: '0123456789abcdef',
          role: 'front',
          sourceOrigin: 'capture',
        },
        {
          plaintextBytes: back,
          thumbnailBytes: utf8ToBytes('t2'),
          mimeType: 'image/jpeg',
          widthPx: 1200,
          heightPx: 800,
          byteSize: back.length,
          sha256: sha256Hex(back),
          perceptualHash: 'fedcba9876543210',
          role: 'back',
          sourceOrigin: 'capture',
        },
      ],
    });

    const loaded = await repo.getDocumentWithPhotos(created.documentId);
    assert.ok(loaded);
    assert.equal(loaded.photos.length, 2);
    assert.equal(loaded.photos[0].role, 'front');
    assert.equal(loaded.photos[1].role, 'back');
    assert.equal(loaded.photos[0].page_order, 0);
    assert.equal(loaded.photos[1].page_order, 1);

    // Exact + near duplicate detection
    const dupes = await repo.findDuplicates({
      sha256: sha256Hex(front),
      perceptualHash: '0123456789abcdee', // distance 1
    });
    assert.equal(dupes.length, 1);
    assert.equal(dupes[0].matchType, 'exact');

    const nearDupes = await repo.findDuplicates({
      sha256: sha256Hex(utf8ToBytes('different-compression')),
      perceptualHash: '0123456789abcdee', // Hamming dist = 1
    });
    assert.equal(nearDupes.length, 1);
    assert.equal(nearDupes[0].matchType, 'near');
    assert.equal(nearDupes[0].hammingDistance, 1);

    // Two-phase deletion removes DB row, photos, vectors, and encrypted blobs
    await repo.deleteDocument(created.documentId, mediaVault);
    assert.equal(await repo.getDocumentWithPhotos(created.documentId), null);
    const counts = await repo.getVaultCounts();
    assert.equal(counts.documents, 0);
    assert.equal(counts.photos, 0);
    assert.equal(counts.pendingTombstones, 0);

    await db.close();
  });

  it('indexes English and Devanagari/Hindi OCR in FTS5 and fuses with vector RRF', async () => {
    const { db, mediaVault, repo, search, embedder } = await setupVault();

    const makeDoc = async (
      title: string,
      docType: 'receipt' | 'bill' | 'prescription',
      issuer: string,
      docDate: string,
      amount: number,
      ocr: string,
      invoiceNumber: string
    ) => {
      const b = utf8ToBytes(title + ocr);
      const created = await repo.ingestNewDocument({
        mediaVault,
        photos: [
          {
            plaintextBytes: b,
            thumbnailBytes: utf8ToBytes('thumb'),
            mimeType: 'image/jpeg',
            widthPx: 800,
            heightPx: 1200,
            byteSize: b.length,
            sha256: sha256Hex(b),
            role: 'page',
            sourceOrigin: 'capture',
          },
        ],
      });
      await repo.applyExtractionResult({
        documentId: created.documentId,
        modelId: 'test-model',
        promptVersion: 'v1.0.0',
        payload: {
          title,
          doc_type: docType,
          issuer,
          doc_date: docDate,
          amount_minor_units: amount,
          currency: 'INR',
          raw_ocr_text: ocr,
          metadata: {
            invoice_number: invoiceNumber,
            due_date: null,
            expiry_date: null,
            id_number_last4: null,
            patient_or_holder: null,
            doctor_name: null,
            policy_or_warranty_ref: null,
            serial_number: null,
            summary: title,
            language_codes: ['en', 'hi'],
            tags: [docType],
          },
        },
      });
      const vec = await embedder.embed(`${title} ${issuer} ${ocr}`);
      await repo.saveEmbedding({
        documentId: created.documentId,
        embedding: vec,
        modelId: embedder.modelId,
      });
      return created.documentId;
    };

    await makeDoc(
      'Apollo Pharmacy Bill',
      'receipt',
      'Apollo Pharmacy',
      '2026-11-10',
      54000,
      'Paracetamol 500mg Tax Invoice अपोलो फार्मेसी',
      'AP-101'
    );
    await makeDoc(
      'BESCOM Electricity Bill',
      'bill',
      'BESCOM',
      '2026-12-01',
      215000,
      'Electricity consumption meter reading 452 kWh',
      'EL-882'
    );

    // Hybrid search (English keyword + vector)
    const queryVec = await embedder.embed('apollo paracetamol');
    const hits = await search.search({
      filter: { query: 'apollo paracetamol', docType: 'receipt' },
      queryVector: queryVec,
    });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].document.title, 'Apollo Pharmacy Bill');
    assert.equal(hits[0].matchSource, 'hybrid');
    assert.equal(hits[0].document.invoice_number, 'AP-101'); // VIRTUAL generated column!

    // Devanagari / Hindi FTS5 search
    const hindiHits = await search.search({
      filter: { query: 'अपोलो' },
    });
    assert.equal(hindiHits.length, 1);
    assert.equal(hindiHits[0].document.issuer, 'Apollo Pharmacy');

    // Structured date + amount filter
    const filtered = await search.search({
      filter: { dateFrom: '2026-12-01', minAmountMinor: 100000 },
    });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].document.issuer, 'BESCOM');

    // FTS5 integrity check passes
    const integrity = await search.checkFtsIntegrity();
    assert.equal(integrity.ok, true);

    await db.close();
  });

  it('never overwrites user_overridden=1 fields during AI re-extraction', async () => {
    const { db, mediaVault, repo } = await setupVault();
    const b = utf8ToBytes('receipt-bytes');
    const created = await repo.ingestNewDocument({
      mediaVault,
      photos: [
        {
          plaintextBytes: b,
          thumbnailBytes: utf8ToBytes('t'),
          mimeType: 'image/jpeg',
          widthPx: 800,
          heightPx: 1000,
          byteSize: b.length,
          sha256: sha256Hex(b),
          role: 'page',
          sourceOrigin: 'capture',
        },
      ],
    });

    await repo.applyUserEdits(created.documentId, {
      title: 'My Custom Receipt Title',
      issuer: 'Exact Merchant Name',
      amountMinorUnits: 99900,
      currency: 'INR',
      userNotes: 'reimbursable office lunch',
    });

    // Simulate upgraded AI model returning different values
    const res = await repo.applyExtractionResult({
      documentId: created.documentId,
      modelId: 'gemma-4-upgraded',
      promptVersion: 'v2.0.0',
      payload: {
        title: 'AI Guessed Title',
        doc_type: 'receipt',
        issuer: 'Wrong AI Merchant',
        doc_date: '2026-12-15',
        amount_minor_units: 88800,
        currency: 'INR',
        raw_ocr_text: 'Exact Merchant Name lunch total 999.00',
        metadata: {
          invoice_number: 'INV-42',
          due_date: null,
          expiry_date: null,
          id_number_last4: null,
          patient_or_holder: null,
          doctor_name: null,
          policy_or_warranty_ref: null,
          serial_number: null,
          summary: null,
          language_codes: ['en'],
          tags: ['lunch'],
        },
      },
    });

    const loaded = await repo.getDocumentWithPhotos(created.documentId);
    assert.ok(loaded);
    assert.equal(loaded.title, 'My Custom Receipt Title');
    assert.equal(loaded.issuer, 'Exact Merchant Name');
    assert.equal(loaded.amount_minor_units, 99900);
    assert.equal(loaded.doc_date, '2026-12-15'); // non-overridden field DID update!
    assert.ok(res.suggestions.some((s) => s.fieldKey === 'title'));
    assert.ok(res.suggestions.some((s) => s.fieldKey === 'amount_minor_units'));

    await db.close();
  });
});
