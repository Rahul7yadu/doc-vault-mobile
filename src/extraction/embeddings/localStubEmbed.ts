import { DEFAULT_EMBEDDING_DIM } from '../../domain/types.ts';
import type { EmbeddingAdapter } from '../types.ts';

/**
 * Deterministic offline 256-dim feature-hashing embedder.
 * Serves as the zero-cost, zero-network default slot until an on-device LiteRT-LM
 * EmbeddingGemma (308M / 270M) pack is downloaded or a cloud embedder is configured.
 * Supports Unicode tokens (Latin + Devanagari/Hindi) and character 3-grams for fuzzy matching.
 */
export class LocalStubEmbedder implements EmbeddingAdapter {
  readonly providerId = 'local_stub' as const;
  readonly modelId = 'local-hash-256-v1';
  readonly dimensions: number;
  readonly requiresNetwork = false;

  constructor(dimensions: number = DEFAULT_EMBEDDING_DIM) {
    this.dimensions = dimensions;
  }

  async embed(text: string): Promise<Float32Array> {
    const vec = new Float32Array(this.dimensions);
    const normalized = text
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!normalized) return vec;

    const tokens = normalized.split(' ').filter((t) => t.length > 0);
    for (const token of tokens) {
      // Whole token feature (strong weight)
      addHashedFeature(vec, `w:${token}`, 2.0);
      // Character 3-grams (captures prefix/morphological similarity)
      if (token.length >= 3) {
        for (let i = 0; i <= token.length - 3; i++) {
          addHashedFeature(vec, `c3:${token.slice(i, i + 3)}`, 0.5);
        }
      }
    }

    // L2 normalize for cosine distance
    let sumSq = 0;
    for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
    const norm = Math.sqrt(sumSq);
    if (norm > 0) {
      for (let i = 0; i < vec.length; i++) vec[i] /= norm;
    }
    return vec;
  }
}

function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function addHashedFeature(vec: Float32Array, feature: string, weight: number): void {
  const hash = fnv1a(feature);
  const idx = hash % vec.length;
  const sign = (hash & 0x80000000) === 0 ? 1 : -1;
  vec[idx] += sign * weight;
}
