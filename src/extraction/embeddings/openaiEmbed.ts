import { DEFAULT_EMBEDDING_DIM } from '../../domain/types.ts';
import { assertHttpsEndpoint } from '../../security/privacy.ts';
import type { EmbeddingAdapter } from '../types.ts';

/**
 * OpenAI `text-embedding-3-small` (~$0.01 / 1,000 docs at 500 tok/doc).
 * Uses native MRL dimension shortening to 256 dims to keep sqlite-vec small (~9.8 MB / 10k docs).
 */
export const OPENAI_EMBED_ENDPOINT = 'https://api.openai.com/v1/embeddings';

export class OpenAiEmbedder implements EmbeddingAdapter {
  readonly providerId = 'openai_small' as const;
  readonly modelId = 'text-embedding-3-small';
  readonly dimensions: number;
  readonly requiresNetwork = true;

  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: {
    apiKey: string;
    dimensions?: number;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = config.apiKey;
    this.dimensions = config.dimensions ?? DEFAULT_EMBEDDING_DIM;
    this.fetchImpl = config.fetchImpl ?? fetch;
    assertHttpsEndpoint(OPENAI_EMBED_ENDPOINT);
  }

  async embed(text: string, signal?: AbortSignal): Promise<Float32Array> {
    if (!this.apiKey) throw new Error('Missing OpenAI API key for embeddings.');
    const res = await this.fetchImpl(OPENAI_EMBED_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.modelId,
        input: text.slice(0, 16_000),
        dimensions: this.dimensions,
      }),
      signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenAI embedding failed (HTTP ${res.status}): ${errText.slice(0, 200)}`);
    }
    const json = (await res.json()) as {
      data?: Array<{ embedding?: number[] }>;
    };
    const arr = json.data?.[0]?.embedding;
    if (!arr || arr.length === 0) {
      throw new Error('OpenAI embedding response missing vector data.');
    }
    return Float32Array.from(arr);
  }
}
