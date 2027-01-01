import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  checkServerHealth,
  RemoteServerEmbedder,
  RemoteServerExtractor,
} from '../src/extraction/adapters/remoteServer.ts';
import { ExtractionPipeline } from '../src/extraction/pipeline.ts';
import { VaultRepository } from '../src/db/repository.ts';
import { MediaVault } from '../src/storage/mediaVault.ts';
import { sha256Hex } from '../src/crypto/hash.ts';
import { utf8ToBytes } from '../src/crypto/bytes.ts';
import {
  createTempDir,
  createTestKeyRing,
  NodeFsAdapter,
  NodeSqliteAdapter,
} from './helpers/nodeAdapters.ts';

const MOCK_DOC_RESPONSE = {
  payload: {
    title: 'Coffee House Receipt',
    doc_type: 'receipt',
    issuer: 'Coffee House',
    doc_date: '2026-12-26',
    amount_minor_units: 35000,
    currency: 'INR',
    raw_ocr_text: 'Coffee House Espresso Total Rs 350.00',
    metadata: {
      invoice_number: 'CH-102',
      due_date: null,
      expiry_date: null,
      id_number_last4: null,
      patient_or_holder: null,
      doctor_name: null,
      policy_or_warranty_ref: null,
      serial_number: null,
      summary: 'Espresso coffee',
      language_codes: ['en'],
      tags: ['coffee', 'receipt'],
    },
  },
  extractionModelId: 'google/gemma-4-26b-a4b-it',
  promptVersion: 'v1.0.0',
  embedding: Array.from({ length: 256 }, (_, i) => (i === 0 ? 1 : 0)),
  embeddingModelId: 'local-hash-256-v1',
  usage: { inputTokens: 650, outputTokens: 160 },
};

const dirsToClean: string[] = [];

afterEach(async () => {
  while (dirsToClean.length) {
    await fs.rm(dirsToClean.pop()!, { recursive: true, force: true });
  }
});

describe('RemoteServer client adapters (isolated from server repo)', () => {
  it('checks /health and sends App Check, token, and device ID headers', async () => {
    const capturedHeaders: Record<string, string> = {};
    const mockFetch: typeof fetch = async (url, init) => {
      const target = String(url);
      if (target.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            zeroRetention: true,
            extractionProvider: 'openrouter_gemma4',
            extractionModel: 'google/gemma-4-26b-a4b-it',
            embeddingProvider: 'local_stub',
            embeddingModel: 'local-hash-256-v1',
            embeddingDimensions: 256,
            maxPages: 10,
          }),
          { status: 200 }
        );
      }
      if (target.endsWith('/v1/embed')) {
        Object.assign(capturedHeaders, init?.headers as Record<string, string>);
        return new Response(
          JSON.stringify({
            embedding: Array.from({ length: 256 }, (_, i) => (i === 1 ? 1 : 0)),
            modelId: 'local-hash-256-v1',
            dimensions: 256,
          }),
          { status: 200 }
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const health = await checkServerHealth({
      baseUrl: 'https://docvault.example.workers.dev',
      fetchImpl: mockFetch,
    });
    assert.equal(health.ok, true);
    assert.equal(health.zeroRetention, true);

    const embedder = new RemoteServerEmbedder({
      baseUrl: 'https://docvault.example.workers.dev',
      clientAuthToken: 'dev-token',
      deviceId: 'anon-device-123',
      getAppCheckToken: async () => 'mock-appcheck-jwt',
      fetchImpl: mockFetch,
    });
    const vec = await embedder.embed('espresso receipt');
    assert.equal(vec.length, 256);
    assert.equal(capturedHeaders['x-docvault-client-key'], 'dev-token');
    assert.equal(capturedHeaders['x-docvault-device-id'], 'anon-device-123');
    assert.equal(capturedHeaders['X-Firebase-AppCheck'], 'mock-appcheck-jwt');
  });

  it('completes single-round-trip extract + precomputed embedding via ExtractionPipeline', async () => {
    const mockFetch: typeof fetch = async (url) => {
      if (String(url).endsWith('/v1/process-document')) {
        return new Response(JSON.stringify(MOCK_DOC_RESPONSE), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    };

    const dir = await createTempDir();
    dirsToClean.push(dir);
    const nodeFs = new NodeFsAdapter(dir);
    const keyRing = createTestKeyRing();
    const mediaVault = new MediaVault(nodeFs, keyRing);
    await mediaVault.ensureLayout();
    const db = new NodeSqliteAdapter(path.join(dir, 'vault.db'));
    const repo = new VaultRepository(db);

    const photo = utf8ToBytes('fake-coffee-receipt-jpeg');
    const created = await repo.ingestNewDocument({
      mediaVault,
      photos: [
        {
          plaintextBytes: photo,
          thumbnailBytes: utf8ToBytes('t'),
          mimeType: 'image/jpeg',
          widthPx: 800,
          heightPx: 1200,
          byteSize: photo.length,
          sha256: sha256Hex(photo),
          role: 'page',
          sourceOrigin: 'capture',
        },
      ],
    });

    const extractor = new RemoteServerExtractor({
      baseUrl: 'https://docvault.example.workers.dev',
      clientAuthToken: 'dev-token',
      deviceId: 'anon-device-e2e',
      fetchImpl: mockFetch,
    });
    const embedder = new RemoteServerEmbedder({
      baseUrl: 'https://docvault.example.workers.dev',
      clientAuthToken: 'dev-token',
      deviceId: 'anon-device-e2e',
      fetchImpl: mockFetch,
    });

    const pipeline = new ExtractionPipeline({
      repo,
      mediaVault,
      getExtractor: () => extractor,
      getEmbedder: () => embedder,
    });

    const summary = await pipeline.drainQueue({ maxJobs: 5 });
    assert.equal(summary.processed, 1);
    assert.equal(summary.succeeded, 1);

    const doc = await repo.getDocumentWithPhotos(created.documentId);
    assert.ok(doc);
    assert.equal(doc.status, 'ready');
    assert.equal(doc.title, 'Coffee House Receipt');
    assert.equal(doc.amount_minor_units, 35000);
    assert.equal(doc.embedding_model_id, 'local-hash-256-v1');

    await db.close();
  });
});
