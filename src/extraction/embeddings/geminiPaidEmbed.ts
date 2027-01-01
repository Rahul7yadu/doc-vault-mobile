import { DEFAULT_EMBEDDING_DIM } from '../../domain/types.ts';
import {
  assertGeminiPaidEndpointAllowed,
  assertHttpsEndpoint,
} from '../../security/privacy.ts';
import type { EmbeddingAdapter } from '../types.ts';

/**
 * Gemini `gemini-embedding-001` Paid Tier (~$0.075 / 1k docs std, $0.0375 Batch).
 * Strictly gated by `paidTierConfirmed` — never sends Vault text to Free Tier.
 */
export const GEMINI_EMBED_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent';

export class GeminiPaidEmbedder implements EmbeddingAdapter {
  readonly providerId = 'gemini_paid' as const;
  readonly modelId = 'gemini-embedding-001';
  readonly dimensions: number;
  readonly requiresNetwork = true;

  private readonly apiKey: string;
  private readonly paidTierConfirmed: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(config: {
    apiKey: string;
    paidTierConfirmed: boolean;
    dimensions?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = config.apiKey;
    this.paidTierConfirmed = config.paidTierConfirmed;
    this.dimensions = config.dimensions ?? DEFAULT_EMBEDDING_DIM;
    this.fetchImpl = config.fetchImpl ?? fetch;
    assertHttpsEndpoint(GEMINI_EMBED_ENDPOINT);
    assertGeminiPaidEndpointAllowed({
      modelId: this.modelId,
      paidTierConfirmed: this.paidTierConfirmed,
      hasApiKey: Boolean(this.apiKey),
    });
  }

  async embed(text: string, signal?: AbortSignal): Promise<Float32Array> {
    assertGeminiPaidEndpointAllowed({
      modelId: this.modelId,
      paidTierConfirmed: this.paidTierConfirmed,
      hasApiKey: Boolean(this.apiKey),
    });

    const res = await this.fetchImpl(GEMINI_EMBED_ENDPOINT, {
      method: 'POST',
      headers: {
        'x-goog-api-key': this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: `models/${this.modelId}`,
        content: {
          parts: [{ text: text.slice(0, 8_000) }],
        },
        outputDimensionality: this.dimensions,
      }),
      signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `Gemini Paid embedding failed (HTTP ${res.status}): ${errText.slice(0, 200)}`
      );
    }
    const json = (await res.json()) as {
      embedding?: { values?: number[] };
    };
    const values = json.embedding?.values;
    if (!values || values.length === 0) {
      throw new Error('Gemini embedding response missing values.');
    }
    return Float32Array.from(values);
  }
}
