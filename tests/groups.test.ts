import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  clusterDocumentsByCentroid,
  DocumentGroupingEngine,
  labelDocumentGroup,
  type GroupedDocumentItem,
} from '../src/db/groups.ts';
import { VaultRepository } from '../src/db/repository.ts';
import type { DocType, DocumentRow } from '../src/domain/types.ts';
import { LocalStubEmbedder } from '../src/extraction/embeddings/localStubEmbed.ts';
import { buildEmbeddingSourceText } from '../src/extraction/pipeline.ts';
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

function makeDocItem(
  id: number,
  overrides: Partial<DocumentRow> = {}
): GroupedDocumentItem {
  return {
    document: {
      id,
      uuid: `doc-${id}`,
      status: 'ready',
      title: `Doc ${id}`,
      doc_type: null,
      issuer: null,
      doc_date: '2026-01-01',
      amount_minor_units: null,
      currency: null,
      raw_ocr_text: '',
      user_notes: '',
      metadata_json: '{}',
      schema_version: 1,
      extraction_model_id: null,
      prompt_version: null,
      embedding_model_id: 'local-hash-256-v1',
      user_verified_at_ms: null,
      created_at_ms: id * 1000,
      updated_at_ms: id * 1000,
      ...overrides,
    },
    firstPhoto: null,
  };
}

async function setupVault() {
  const dir = await createTempDir();
  dirsToClean.push(dir);
  const nodeFs = new NodeFsAdapter(dir);
  const keyRing = createTestKeyRing();
  const mediaVault = new MediaVault(nodeFs, keyRing);
  await mediaVault.ensureLayout();
  const db = new NodeSqliteAdapter(path.join(dir, 'vault.db'));
  const repo = new VaultRepository(db);
  const groups = new DocumentGroupingEngine(db);
  const embedder = new LocalStubEmbedder();
  return { db, mediaVault, repo, groups, embedder };
}

async function addDocWithMeta(params: {
  repo: VaultRepository;
  mediaVault: MediaVault;
  embedder?: LocalStubEmbedder;
  title: string;
  docType: DocType;
  issuer: string | null;
  docDate?: string;
  rawOcrText?: string;
  skipEmbedding?: boolean;
  embeddingModelId?: string;
  overrideVector?: Float32Array;
}) {
  const bytes = utf8ToBytes(`img-${params.title}-${Math.random()}`);
  const created = await params.repo.ingestNewDocument({
    mediaVault: params.mediaVault,
    initialTitle: params.title,
    initialDocType: params.docType,
    photos: [
      {
        plaintextBytes: bytes,
        thumbnailBytes: utf8ToBytes('thumb'),
        mimeType: 'image/jpeg',
        widthPx: 800,
        heightPx: 600,
        byteSize: bytes.length,
        sha256: sha256Hex(bytes),
        role: 'page',
        sourceOrigin: 'capture',
      },
    ],
  });

  await params.repo.applyUserEdits(created.documentId, {
    title: params.title,
    docType: params.docType,
    issuer: params.issuer,
    docDate: params.docDate ?? '2026-06-01',
  });

  if (!params.skipEmbedding) {
    const loaded = await params.repo.getDocumentWithPhotos(created.documentId);
    assert.ok(loaded);
    const vec =
      params.overrideVector ??
      (await (params.embedder ?? new LocalStubEmbedder()).embed(
        buildEmbeddingSourceText({
          ...loaded,
          raw_ocr_text: params.rawOcrText ?? '',
        })
      ));
    await params.repo.saveEmbedding({
      documentId: created.documentId,
      embedding: vec,
      modelId: params.embeddingModelId ?? 'local-hash-256-v1',
    });
  }

  return created.documentId;
}

describe('DocumentGroupingEngine & centroid clustering', () => {
  it('clusters similar vectors into non-overlapping groups and keeps singletons out', () => {
    const entries = [
      {
        item: makeDocItem(1, { title: 'Apollo Prescription Jan', issuer: 'Apollo Hospital', doc_type: 'prescription' }),
        vector: new Float32Array([1, 0, 0, 0]),
      },
      {
        item: makeDocItem(2, { title: 'Apollo Prescription Feb', issuer: 'Apollo Hospital', doc_type: 'prescription' }),
        vector: new Float32Array([0.96, 0.2, 0, 0]),
      },
      {
        item: makeDocItem(3, { title: 'Electricity Bill Jan', issuer: 'BESCOM', doc_type: 'bill' }),
        vector: new Float32Array([0, 1, 0, 0]),
      },
      {
        item: makeDocItem(4, { title: 'Electricity Bill Feb', issuer: 'BESCOM', doc_type: 'bill' }),
        vector: new Float32Array([0.1, 0.99, 0, 0]),
      },
      {
        item: makeDocItem(5, { title: 'Unrelated Note', issuer: null, doc_type: 'note' }),
        vector: new Float32Array([0, 0, 1, 0]),
      },
    ];

    const { groups, singletons } = clusterDocumentsByCentroid(entries, {
      threshold: 0.7,
      minGroupSize: 2,
    });

    assert.equal(groups.length, 2);
    assert.equal(singletons.length, 1);
    assert.equal(singletons[0].document.id, 5);

    const labels = groups.map((g) => g.label).sort();
    assert.deepEqual(labels, ['Apollo Hospital', 'BESCOM']);
    assert.ok(groups.every((g) => g.avgSimilarity > 0.9));
  });

  it('labels groups using issuer -> doc_type -> shared keywords -> fallback', () => {
    assert.deepEqual(
      labelDocumentGroup([
        makeDocItem(1, { issuer: 'Tata Power', doc_type: 'bill' }),
        makeDocItem(2, { issuer: 'Tata Power', doc_type: 'receipt' }),
      ]),
      { label: 'Tata Power', source: 'issuer' }
    );

    assert.deepEqual(
      labelDocumentGroup([
        makeDocItem(1, { issuer: 'Store A', doc_type: 'receipt' }),
        makeDocItem(2, { issuer: 'Store B', doc_type: 'receipt' }),
      ]),
      { label: 'Receipts', source: 'doc_type' }
    );

    assert.deepEqual(
      labelDocumentGroup([
        makeDocItem(1, { title: 'Laptop Warranty Card', doc_type: 'warranty' }),
        makeDocItem(2, { title: 'Laptop Repair Letter', doc_type: 'letter' }),
      ]),
      { label: 'Laptop', source: 'keywords' }
    );

    assert.deepEqual(
      labelDocumentGroup([
        makeDocItem(1, { title: 'Alpha', doc_type: 'note' }),
        makeDocItem(2, { title: 'Beta', doc_type: 'letter' }),
      ]),
      { label: 'Related Documents', source: 'fallback' }
    );
  });

  it('groups Vault documents from SQLite, tracks pending & mismatched models, and caches cleanly', async () => {
    const { mediaVault, repo, groups, embedder } = await setupVault();

    await addDocWithMeta({
      repo,
      mediaVault,
      embedder,
      title: 'BESCOM Electricity Bill January',
      docType: 'bill',
      issuer: 'BESCOM',
      docDate: '2026-01-10',
      rawOcrText: 'Electricity Bill consumer number 12345 units consumed 220',
    });
    await addDocWithMeta({
      repo,
      mediaVault,
      embedder,
      title: 'BESCOM Electricity Bill February',
      docType: 'bill',
      issuer: 'BESCOM',
      docDate: '2026-02-10',
      rawOcrText: 'Electricity Bill consumer number 12345 units consumed 245',
    });
    await addDocWithMeta({
      repo,
      mediaVault,
      embedder,
      title: 'Pending Passport Scan',
      docType: 'id_card',
      issuer: 'Govt of India',
      skipEmbedding: true,
    });
    await addDocWithMeta({
      repo,
      mediaVault,
      title: 'Cloud Embedded Receipt',
      docType: 'receipt',
      issuer: 'Amazon',
      embeddingModelId: 'text-embedding-3-small',
      overrideVector: new Float32Array([0.1, 0.2, 0.3, 0.4]),
    });

    const first = await groups.computeGroups({
      preferredModelId: 'local-hash-256-v1',
    });

    assert.equal(first.activeModelId, 'local-hash-256-v1');
    assert.equal(first.groups.length, 1);
    assert.equal(first.groups[0].label, 'BESCOM');
    assert.equal(first.groups[0].count, 2);
    assert.equal(first.pendingEmbeddingCount, 1);
    assert.equal(first.mismatchedModelCount, 1);
    assert.equal(first.ungrouped.length, 2);

    // Cached lookup returns identical object reference when DB hasn't changed
    const second = await groups.computeGroups({
      preferredModelId: 'local-hash-256-v1',
    });
    assert.equal(second.computedAtMs, first.computedAtMs);

    // getCachedGroup resolves group by ID for the detail screen
    const cachedGroup = groups.getCachedGroup(first.groups[0].id);
    assert.ok(cachedGroup);
    assert.equal(cachedGroup.label, 'BESCOM');
  });
});
