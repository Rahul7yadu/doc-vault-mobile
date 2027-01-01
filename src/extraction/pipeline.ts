import type { VaultRepository } from '../db/repository.ts';
import type { DocumentWithPhotos, PendingSuggestion, ProcessingJobRow } from '../domain/types.ts';
import { PrivacyPolicyError } from '../security/privacy.ts';
import type { MediaVault } from '../storage/mediaVault.ts';
import { getOnDeviceOcrEngine } from './ocr.ts';
import { PipelineProgressTracker, type PipelineStepId } from './progress.ts';
import type {
  EmbeddingAdapter,
  ExtractionAdapter,
  ExtractionImageInput,
} from './types.ts';

/**
 * Three-stage offline extraction queue processor (ADR-0003):
 * - Always drained in the foreground when app activates / connectivity returns.
 * - Also triggered opportunistically by WorkManager (Android) / BGProcessingTask (iOS).
 * - Uses atomic job claiming + idempotency keys so overlapping drains never double-process.
 * - Deletes ephemeral outbound resized copies immediately after each API call.
 */

export interface OutboundImagePreparer {
  prepare(decryptedBytes: Uint8Array, mimeType: string): Promise<{
    bytes: Uint8Array;
    mimeType: string;
  }>;
}

export interface DrainSummary {
  processed: number;
  succeeded: number;
  failed: number;
  suggestionsGenerated: PendingSuggestion[];
}

export function isRetryableExtractionError(err: unknown): boolean {
  if (err instanceof PrivacyPolicyError) return false;
  const status = (err as { status?: number })?.status;
  if (typeof status === 'number') {
    if (status === 408 || status === 429) return true;
    if (status >= 500 && status <= 599) return true;
    if (status >= 400 && status < 500) return false;
  }
  const msg = String((err as Error)?.message ?? '').toLowerCase();
  if (
    msg.includes('missing') && msg.includes('api key')
  ) {
    return false;
  }
  if (msg.includes('blocked') && msg.includes('free')) {
    return false;
  }
  if (msg.includes('not found')) {
    return false;
  }
  return true;
}

export function buildEmbeddingSourceText(doc: DocumentWithPhotos): string {
  const parts: string[] = [];
  if (doc.title) parts.push(doc.title);
  if (doc.doc_type) parts.push(doc.doc_type);
  if (doc.issuer) parts.push(doc.issuer);
  if (doc.doc_date) parts.push(doc.doc_date);
  if (doc.user_notes) parts.push(doc.user_notes);
  try {
    const meta = JSON.parse(doc.metadata_json || '{}') as {
      summary?: string | null;
      tags?: string[];
      invoice_number?: string | null;
    };
    if (meta.summary) parts.push(meta.summary);
    if (meta.invoice_number) parts.push(meta.invoice_number);
    if (Array.isArray(meta.tags) && meta.tags.length > 0) {
      parts.push(meta.tags.join(' '));
    }
  } catch {
    // ignore invalid json
  }
  if (doc.raw_ocr_text) parts.push(doc.raw_ocr_text.slice(0, 4000));
  return parts.join('\n').trim();
}

export class ExtractionPipeline {
  readonly progress: PipelineProgressTracker;
  private readonly repo: VaultRepository;
  private readonly mediaVault: MediaVault;
  private readonly getExtractor: () => ExtractionAdapter;
  private readonly getEmbedder: () => EmbeddingAdapter;
  private readonly isOnline: () => Promise<boolean>;
  private readonly imagePreparer?: OutboundImagePreparer;
  private draining = false;

  constructor(params: {
    repo: VaultRepository;
    mediaVault: MediaVault;
    getExtractor: () => ExtractionAdapter;
    getEmbedder: () => EmbeddingAdapter;
    isOnline?: () => Promise<boolean>;
    imagePreparer?: OutboundImagePreparer;
    progress?: PipelineProgressTracker;
  }) {
    this.repo = params.repo;
    this.mediaVault = params.mediaVault;
    this.getExtractor = params.getExtractor;
    this.getEmbedder = params.getEmbedder;
    this.isOnline = params.isOnline ?? (async () => true);
    this.imagePreparer = params.imagePreparer;
    this.progress = params.progress ?? new PipelineProgressTracker();
  }

  async drainQueue(options?: {
    maxJobs?: number;
    nowMs?: number;
  }): Promise<DrainSummary> {
    const summary: DrainSummary = {
      processed: 0,
      succeeded: 0,
      failed: 0,
      suggestionsGenerated: [],
    };
    if (this.draining) return summary;
    this.draining = true;

    const maxJobs = options?.maxJobs ?? 10;
    try {
      for (let i = 0; i < maxJobs; i++) {
        const nowMs = options?.nowMs ?? Date.now();
        const job = await this.repo.claimNextDueJob(nowMs);
        if (!job) break;

        summary.processed++;
        let activeStep: PipelineStepId =
          job.job_type === 'embed' ? 'embed_index' : 'llm_extract';
        try {
          const suggestions = await this.runJob(job, nowMs, (step) => {
            activeStep = step;
          });
          await this.repo.markJobSucceeded(job.id, nowMs);
          summary.succeeded++;
          summary.suggestionsGenerated.push(...suggestions);
        } catch (err) {
          const msg = (err as Error)?.message ?? String(err);
          summary.failed++;
          this.progress.markFailed(job.document_id, activeStep, msg);
          await this.repo.markJobFailed({
            job,
            error: msg,
            retryable: isRetryableExtractionError(err),
            nowMs,
          });
        }
      }
    } finally {
      this.draining = false;
    }

    return summary;
  }

  private async runJob(
    job: ProcessingJobRow,
    nowMs: number,
    onStep?: (step: PipelineStepId) => void
  ): Promise<PendingSuggestion[]> {
    const doc = await this.repo.getDocumentWithPhotos(job.document_id);
    if (!doc) {
      throw new Error(`Document ${job.document_id} not found.`);
    }

    if (job.job_type === 'embed') {
      onStep?.('embed_index');
      const embedder = this.getEmbedder();
      this.progress.setStep(
        doc.id,
        'embed_index',
        'active',
        `Embedding with ${embedder.modelId} (${embedder.dimensions}-dim)`
      );
      if (embedder.requiresNetwork && !(await this.isOnline())) {
        throw new Error('Offline: waiting for connection to embed document.');
      }
      const text = buildEmbeddingSourceText(doc);
      if (!text) {
        this.progress.markCompleted(doc.id, 'Saved (no text to embed)');
        return [];
      }
      const vector = await embedder.embed(text);
      await this.repo.saveEmbedding({
        documentId: doc.id,
        embedding: vector,
        modelId: embedder.modelId,
        nowMs,
      });
      this.progress.setStep(
        doc.id,
        'embed_index',
        'done',
        `Stored ${vector.length}-dim vector via ${embedder.modelId}`
      );
      this.progress.markCompleted(doc.id, 'Indexed in keyword + vector search');
      return [];
    }

    // OCR + Extraction (or Re-extraction)
    onStep?.('llm_extract');
    const extractor = this.getExtractor();
    this.progress.setStep(
      doc.id,
      'llm_extract',
      'active',
      extractor.requiresNetwork
        ? `Sending to ${extractor.modelId}`
        : 'Running offline extraction'
    );
    const ocrEngine = getOnDeviceOcrEngine();
    let ocrText = doc.raw_ocr_text;

    const images: ExtractionImageInput[] = [];
    for (const photo of doc.photos) {
      if (photo.missing_media === 1) continue;
      const decrypted = await this.mediaVault.decryptPhoto({
        vaultKey: photo.vault_key,
        docUuid: doc.uuid,
        photoUuid: photo.uuid,
      });

      // Run on-device OCR first if available so FTS5 works offline immediately
      if (ocrEngine && (!ocrText || job.job_type === 'ocr')) {
        const recognized = await ocrEngine.recognize(decrypted, photo.mime_type);
        if (recognized.trim()) {
          ocrText = [ocrText, recognized].filter(Boolean).join('\n---\n');
          await this.repo.saveOcrText(doc.id, ocrText, nowMs);
        }
      }

      if (extractor.sendsRawImages) {
        const prepared = this.imagePreparer
          ? await this.imagePreparer.prepare(decrypted, photo.mime_type)
          : { bytes: decrypted, mimeType: photo.mime_type };
        images.push({
          bytes: prepared.bytes,
          mimeType: prepared.mimeType,
          pageOrder: photo.page_order,
          role: photo.role,
        });
      }
    }

    if (job.job_type === 'ocr' || job.job_type === 'preprocess') {
      return [];
    }

    if (extractor.requiresNetwork && !(await this.isOnline())) {
      throw new Error('Offline: queued to analyze once back online.');
    }

    const res = await extractor.extract({
      images,
      ocrText,
      mediaResolution: 'medium',
    });

    this.progress.setStep(
      doc.id,
      'llm_extract',
      'done',
      `Extracted via ${res.modelId} (${res.latencyMs} ms)`
    );

    onStep?.('save_structured');
    this.progress.setStep(
      doc.id,
      'save_structured',
      'active',
      'Validating JSON & updating FTS5 index'
    );

    const hasServerEmbedding = Boolean(res.precomputedEmbedding);
    const applied = await this.repo.applyExtractionResult({
      documentId: doc.id,
      payload: res.payload,
      modelId: res.modelId,
      promptVersion: res.promptVersion,
      skipEmbedQueue: hasServerEmbedding,
      nowMs,
    });

    this.progress.setStep(
      doc.id,
      'save_structured',
      'done',
      res.payload.title ? `Saved "${res.payload.title}"` : 'Structured record saved'
    );

    if (res.precomputedEmbedding) {
      onStep?.('embed_index');
      this.progress.setStep(
        doc.id,
        'embed_index',
        'active',
        `Saving ${res.precomputedEmbedding.vector.length}-dim server vector…`
      );
      await this.repo.saveEmbedding({
        documentId: doc.id,
        embedding: res.precomputedEmbedding.vector,
        modelId: res.precomputedEmbedding.modelId,
        nowMs,
      });
      this.progress.setStep(
        doc.id,
        'embed_index',
        'done',
        `Stored ${res.precomputedEmbedding.vector.length}-dim vector via ${res.precomputedEmbedding.modelId}`
      );
      this.progress.markCompleted(doc.id, 'Processed on server & indexed locally');
    } else {
      // Move UI seamlessly into the embedding step that applyExtractionResult just queued
      this.progress.setStep(doc.id, 'embed_index', 'active', 'Preparing embedding…');
    }

    return applied.suggestions;
  }
}
