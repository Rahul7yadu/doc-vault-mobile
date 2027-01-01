import type { ExtractedDocumentPayload } from '../domain/schema.ts';
import type { EmbeddingProviderId, ExtractionProviderId } from '../domain/types.ts';

export interface ExtractionImageInput {
  mimeType: string;
  /** Ephemeral EXIF-stripped resized image bytes (1024-1536 px long edge). */
  bytes: Uint8Array;
  pageOrder: number;
  role: string;
}

export interface ExtractionRequest {
  images: ExtractionImageInput[];
  /** Optional on-device OCR text collected prior to cloud structuring. */
  ocrText?: string;
  /** Gemini-specific resolution knob to cap visual tokens. */
  mediaResolution?: 'low' | 'medium' | 'high';
  signal?: AbortSignal;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
}

export interface ExtractionResponse {
  payload: ExtractedDocumentPayload;
  modelId: string;
  providerId: ExtractionProviderId;
  promptVersion: string;
  usage?: TokenUsage;
  latencyMs: number;
  /** Optional embedding already computed by the remote Doc Vault server in the same round-trip. */
  precomputedEmbedding?: {
    vector: Float32Array;
    modelId: string;
  };
  /** If true, this error should not trigger retry loops vs retryable network errors. */
  usedFallback?: boolean;
}

export interface ExtractionAdapter {
  readonly providerId: ExtractionProviderId;
  readonly modelId: string;
  readonly requiresNetwork: boolean;
  readonly sendsRawImages: boolean;
  extract(request: ExtractionRequest): Promise<ExtractionResponse>;
}

export interface EmbeddingAdapter {
  readonly providerId: EmbeddingProviderId;
  readonly modelId: string;
  readonly dimensions: number;
  readonly requiresNetwork: boolean;
  embed(text: string, signal?: AbortSignal): Promise<Float32Array>;
}
