import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { OpenRouterGemmaAdapter } from '../src/extraction/adapters/openrouterGemma.ts';
import {
  GEMINI_API_REVISION,
  GEMINI_INTERACTIONS_ENDPOINT,
  GeminiPaidAdapter,
} from '../src/extraction/adapters/geminiPaid.ts';
import { OpenAiNanoAdapter } from '../src/extraction/adapters/openaiNano.ts';
import { LocalOcrOnlyAdapter } from '../src/extraction/adapters/localOcrOnly.ts';
import { ExtractionPipeline } from '../src/extraction/pipeline.ts';
import { LocalStubEmbedder } from '../src/extraction/embeddings/localStubEmbed.ts';
import { PrivacyPolicyError } from '../src/security/privacy.ts';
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

const SAMPLE_PAYLOAD_JSON = JSON.stringify({
  title: 'Fresh Mart Receipt',
  doc_type: 'receipt',
  issuer: 'Fresh Mart',
  doc_date: '2026-12-20',
  amount_minor_units: 42500,
  currency: 'INR',
  raw_ocr_text: 'Fresh Mart Total Rs 425.00',
  metadata: {
    invoice_number: 'FM-99',
    due_date: null,
    expiry_date: null,
    id_number_last4: null,
    patient_or_holder: null,
    doctor_name: null,
    policy_or_warranty_ref: null,
    serial_number: null,
    summary: 'Groceries',
    language_codes: ['en'],
    tags: ['groceries'],
  },
});

const dirsToClean: string[] = [];

afterEach(async () => {
  while (dirsToClean.length) {
    await fs.rm(dirsToClean.pop()!, { recursive: true, force: true });
  }
});

describe('Extraction Adapters & Privacy Guards', () => {
  it('OpenRouterGemmaAdapter enforces ZDR routing and disables reasoning tokens', async () => {
    let capturedBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          model: 'google/gemma-4-26b-a4b-it',
          choices: [{ message: { content: SAMPLE_PAYLOAD_JSON } }],
          usage: { prompt_tokens: 760, completion_tokens: 180 },
        }),
        { status: 200 }
      );
    };

    const adapter = new OpenRouterGemmaAdapter({
      apiKey: 'sk-test',
      fetchImpl: mockFetch,
    });
    const res = await adapter.extract({
      images: [{ mimeType: 'image/jpeg', bytes: utf8ToBytes('img'), pageOrder: 0, role: 'page' }],
    });

    assert.equal(res.payload.issuer, 'Fresh Mart');
    assert.deepEqual(capturedBody?.['provider'], {
      zdr: true,
      data_collection: 'deny',
      require_parameters: true,
    });
    assert.deepEqual(capturedBody?.['reasoning'], { enabled: false });
  });

  it('GeminiPaidAdapter sends Interactions API revision header and HARD-BLOCKS free tier / gemma-4', async () => {
    // Unconfirmed paid tier MUST throw PrivacyPolicyError
    assert.throws(
      () => new GeminiPaidAdapter({ apiKey: 'AIzaTest', paidTierConfirmed: false }),
      PrivacyPolicyError
    );
    // gemma-4 on ai.google.dev MUST be blocked even if paidTierConfirmed is true
    assert.throws(
      () =>
        new GeminiPaidAdapter({
          apiKey: 'AIzaTest',
          paidTierConfirmed: true,
          modelId: 'gemma-4-26b-a4b-it',
        }),
      PrivacyPolicyError
    );

    let capturedUrl = '';
    let capturedRevision = '';
    let capturedBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedRevision = (init?.headers as Record<string, string>)['Api-Revision'];
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          output_text: SAMPLE_PAYLOAD_JSON,
          usage: { total_input_tokens: 600, total_output_tokens: 190 },
        }),
        { status: 200 }
      );
    };

    const adapter = new GeminiPaidAdapter({
      apiKey: 'AIzaTest',
      paidTierConfirmed: true,
      modelId: 'gemini-3.8-flash',
      fetchImpl: mockFetch,
    });
    const res = await adapter.extract({
      images: [{ mimeType: 'image/jpeg', bytes: utf8ToBytes('img'), pageOrder: 0, role: 'page' }],
      mediaResolution: 'medium',
    });

    assert.equal(capturedUrl, GEMINI_INTERACTIONS_ENDPOINT);
    assert.equal(capturedRevision, GEMINI_API_REVISION);
    assert.equal(capturedBody['model'], 'gemini-3.8-flash');
    assert.equal(res.modelId, 'gemini-3.8-flash');
    assert.equal(
      (capturedBody['response_format'] as { mime_type: string }).mime_type,
      'application/json'
    );
    assert.equal(res.payload.amount_minor_units, 42500);
  });

  it('OpenAiNanoAdapter uses strict:true JSON schema and minimal reasoning effort', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    const mockFetch: typeof fetch = async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          model: 'gpt-5-nano',
          choices: [{ message: { content: SAMPLE_PAYLOAD_JSON } }],
        }),
        { status: 200 }
      );
    };

    const adapter = new OpenAiNanoAdapter({ apiKey: 'sk-openai', fetchImpl: mockFetch });
    const res = await adapter.extract({
      images: [{ mimeType: 'image/jpeg', bytes: utf8ToBytes('img'), pageOrder: 0, role: 'page' }],
    });
    assert.equal(capturedBody?.['reasoning_effort'], 'minimal');
    assert.equal(
      (capturedBody?.['response_format'] as { json_schema: { strict: boolean } }).json_schema
        .strict,
      true
    );
    assert.equal(res.payload.doc_date, '2026-12-20');
  });

  it('LocalOcrOnlyAdapter parses basic totals offline without network calls', async () => {
    const adapter = new LocalOcrOnlyAdapter();
    const res = await adapter.extract({
      images: [],
      ocrText: 'City Pharmacy\nDate: 2026-12-12\nGrand Total: Rs 1,250.75',
    });
    assert.equal(res.usedFallback, true);
    assert.equal(res.payload.doc_date, '2026-12-12');
    assert.equal(res.payload.amount_minor_units, 125075);
    assert.equal(res.payload.currency, 'INR');
  });
});

describe('ExtractionPipeline queue durability & retry backoff', () => {
  it('retries transient failures with backoff and completes full extract + embed lifecycle', async () => {
    const dir = await createTempDir();
    dirsToClean.push(dir);
    const nodeFs = new NodeFsAdapter(dir);
    const keyRing = createTestKeyRing();
    const mediaVault = new MediaVault(nodeFs, keyRing);
    await mediaVault.ensureLayout();
    const db = new NodeSqliteAdapter(path.join(dir, 'vault.db'));
    const repo = new VaultRepository(db);

    const t0 = Date.UTC(2026, 11, 21);
    const b = utf8ToBytes('photo-bytes');
    const created = await repo.ingestNewDocument({
      mediaVault,
      nowMs: t0,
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

    let calls = 0;
    const flakyExtractor = new OpenRouterGemmaAdapter({
      apiKey: 'sk-test',
      fetchImpl: async () => {
        calls++;
        if (calls === 1) {
          return new Response('rate limit', { status: 429 });
        }
        return new Response(
          JSON.stringify({
            model: 'google/gemma-4-26b-a4b-it',
            choices: [{ message: { content: SAMPLE_PAYLOAD_JSON } }],
          }),
          { status: 200 }
        );
      },
    });

    const pipeline = new ExtractionPipeline({
      repo,
      mediaVault,
      getExtractor: () => flakyExtractor,
      getEmbedder: () => new LocalStubEmbedder(),
    });

    const observedSteps: string[] = [];
    pipeline.progress.subscribe(created.documentId, (snap) => {
      observedSteps.push(`${snap.currentStep}:${snap.isComplete ? 'done' : snap.error ? 'err' : 'run'}`);
    });
    pipeline.progress.start(created.documentId, true);

    const first = await pipeline.drainQueue({ maxJobs: 5, nowMs: t0 });
    assert.equal(first.failed, 1);
    assert.ok(pipeline.progress.get(created.documentId)?.error);

    // Retry shouldn't run immediately before backoff expires
    const immediate = await pipeline.drainQueue({ maxJobs: 5, nowMs: t0 + 1000 });
    assert.equal(immediate.processed, 0);

    // Once backoff elapses, extraction succeeds AND queues + runs embedding job
    const second = await pipeline.drainQueue({ maxJobs: 5, nowMs: t0 + 60_000 });
    assert.equal(second.succeeded, 2); // extract_meta + embed

    const finalSnap = pipeline.progress.get(created.documentId);
    assert.equal(finalSnap?.isComplete, true);
    assert.equal(finalSnap?.fraction, 1);
    assert.ok(observedSteps.some((s) => s.startsWith('llm_extract:')));
    assert.ok(observedSteps.some((s) => s.startsWith('save_structured:')));
    assert.ok(observedSteps.some((s) => s.startsWith('embed_index:')));
    assert.ok(observedSteps.includes('completed:done'));

    const doc = await repo.getDocumentWithPhotos(created.documentId);
    assert.ok(doc);
    assert.equal(doc.status, 'ready');
    assert.equal(doc.issuer, 'Fresh Mart');
    assert.equal(doc.embedding_model_id, 'local-hash-256-v1');

    await db.close();
  });
});
