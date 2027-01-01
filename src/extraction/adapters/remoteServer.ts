import { bytesToBase64 } from '../../crypto/bytes.ts';
import { DEFAULT_EMBEDDING_DIM } from '../../domain/types.ts';
import { ExtractedDocumentSchema } from '../../domain/schema.ts';
import { assertHttpsEndpoint } from '../../security/privacy.ts';
import type {
  EmbeddingAdapter,
  ExtractionAdapter,
  ExtractionRequest,
  ExtractionResponse,
} from '../types.ts';

/**
 * Thin client adapters for the separate zero-retention Doc Vault processing server.
 * The client sends ONLY the EXIF-stripped resized image (or search query string);
 * the server holds all LLM/embedding API keys and does all extraction, validation, and embedding.
 */

export interface RemoteServerConfig {
  baseUrl: string;
  clientAuthToken?: string;
  /** Anonymous random per-install ID used solely for server monthly quota accounting. */
  deviceId?: string;
  /** Optional provider returning a Firebase App Check (Play Integrity / App Attest) JWT. */
  getAppCheckToken?: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

async function buildHeaders(config: RemoteServerConfig): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (config.clientAuthToken && config.clientAuthToken.trim()) {
    headers['x-docvault-client-key'] = config.clientAuthToken.trim();
  }
  if (config.deviceId && config.deviceId.trim()) {
    headers['x-docvault-device-id'] = config.deviceId.trim();
  }
  if (config.getAppCheckToken) {
    const appCheckToken = await config.getAppCheckToken();
    if (appCheckToken && appCheckToken.trim()) {
      headers['X-Firebase-AppCheck'] = appCheckToken.trim();
    }
  }
  return headers;
}

export class RemoteServerExtractor implements ExtractionAdapter {
  readonly providerId = 'remote_server' as const;
  readonly modelId = 'docvault-server';
  readonly requiresNetwork = true;
  readonly sendsRawImages = true;

  private readonly baseUrl: string;
  private readonly config: RemoteServerConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: RemoteServerConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.config = config;
    this.fetchImpl = config.fetchImpl ?? fetch;
    assertHttpsEndpoint(this.baseUrl, { allowLocalHttp: true });
  }

  async extract(request: ExtractionRequest): Promise<ExtractionResponse> {
    const start = Date.now();
    const url = `${this.baseUrl}/v1/process-document`;

    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: await buildHeaders(this.config),
      body: JSON.stringify({
        images: request.images.map((img) => ({
          mimeType: img.mimeType,
          dataBase64: bytesToBase64(img.bytes),
          pageOrder: img.pageOrder,
          role: img.role,
        })),
        ocrText: request.ocrText,
        mediaResolution: request.mediaResolution ?? 'medium',
      }),
      signal: request.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      const err = new Error(
        `Server processing failed (HTTP ${res.status}): ${errBody.slice(0, 240)}`
      ) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }

    const json = (await res.json()) as {
      payload: unknown;
      extractionModelId?: string;
      promptVersion?: string;
      embedding?: number[];
      embeddingModelId?: string;
      usage?: {
        inputTokens: number;
        outputTokens: number;
        reasoningTokens?: number;
      };
    };

    const parsed = ExtractedDocumentSchema.safeParse(json.payload);
    if (!parsed.success) {
      throw new Error(
        `Server returned invalid document schema: ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`
      );
    }

    const precomputedEmbedding =
      Array.isArray(json.embedding) && json.embedding.length > 0
        ? {
            vector: Float32Array.from(json.embedding),
            modelId: json.embeddingModelId ?? 'docvault-server-embed',
          }
        : undefined;

    return {
      payload: parsed.data,
      modelId: json.extractionModelId ?? this.modelId,
      providerId: this.providerId,
      promptVersion: json.promptVersion ?? 'v1.0.0',
      usage: json.usage,
      latencyMs: Date.now() - start,
      precomputedEmbedding,
    };
  }
}

export class RemoteServerEmbedder implements EmbeddingAdapter {
  readonly providerId = 'remote_server' as const;
  readonly modelId = 'docvault-server-embed';
  readonly dimensions = DEFAULT_EMBEDDING_DIM;
  readonly requiresNetwork = true;

  private readonly baseUrl: string;
  private readonly config: RemoteServerConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: RemoteServerConfig) {
    this.baseUrl = normalizeBaseUrl(config.baseUrl);
    this.config = config;
    this.fetchImpl = config.fetchImpl ?? fetch;
    assertHttpsEndpoint(this.baseUrl, { allowLocalHttp: true });
  }

  async embed(text: string, signal?: AbortSignal): Promise<Float32Array> {
    const res = await this.fetchImpl(`${this.baseUrl}/v1/embed`, {
      method: 'POST',
      headers: await buildHeaders(this.config),
      body: JSON.stringify({ text: text.slice(0, 16_000) }),
      signal,
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Server embed failed (HTTP ${res.status}): ${errBody.slice(0, 200)}`);
    }
    const json = (await res.json()) as { embedding?: number[] };
    if (!Array.isArray(json.embedding) || json.embedding.length === 0) {
      throw new Error('Server embed response missing embedding vector.');
    }
    return Float32Array.from(json.embedding);
  }
}

export interface ServerHealthResponse {
  ok: boolean;
  zeroRetention: boolean;
  authMode?: string;
  monthlyDocQuota?: number;
  monthlyEmbedQuota?: number;
  extractionProvider: string;
  extractionModel: string;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingDimensions: number;
  maxPages: number;
}

export async function checkServerHealth(
  config: RemoteServerConfig
): Promise<ServerHealthResponse> {
  const base = normalizeBaseUrl(config.baseUrl);
  assertHttpsEndpoint(base, { allowLocalHttp: true });
  const f = config.fetchImpl ?? fetch;
  const res = await f(`${base}/health`, { method: 'GET' });
  if (!res.ok) {
    throw new Error(`Server health check failed (HTTP ${res.status})`);
  }
  return (await res.json()) as ServerHealthResponse;
}
