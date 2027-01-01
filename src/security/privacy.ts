import type { EmbeddingProviderId, ExtractionProviderId } from '../domain/types.ts';

/**
 * Privacy posture & API policy guards (ADR-0004, mvp-spec §8.1).
 * Explicitly forbids Gemini API Free Tier endpoints for personal documents because
 * Google's Unpaid Services terms permit product-improvement training and human review.
 */

export interface ProviderPrivacyDescriptor {
  id: ExtractionProviderId;
  label: string;
  modelId: string;
  estimatedCostPer1k: string;
  privacySummary: string;
  requiresPaidTierConfirmation: boolean;
  sendsRawImages: boolean;
  endpointHost: string;
}

export const EXTRACTION_PROVIDER_INFO: Record<ExtractionProviderId, ProviderPrivacyDescriptor> = {
  remote_server: {
    id: 'remote_server',
    label: 'Doc Vault Server (Zero User API Key)',
    modelId: 'server-managed',
    estimatedCostPer1k: 'Server-managed',
    privacySummary: 'Client only sends a resized EXIF-stripped image; server handles extraction & embedding with zero retention.',
    requiresPaidTierConfirmation: false,
    sendsRawImages: true,
    endpointHost: 'server-configured',
  },
  openrouter_gemma4: {
    id: 'openrouter_gemma4',
    label: 'Gemma 4 26B (OpenRouter ZDR / DeepInfra)',
    modelId: 'google/gemma-4-26b-a4b-it',
    estimatedCostPer1k: '$0.14–$0.18 / 1k',
    privacySummary: 'Zero Data Retention requested (`provider.zdr: true`); no training or disk retention.',
    requiresPaidTierConfirmation: false,
    sendsRawImages: true,
    endpointHost: 'openrouter.ai',
  },
  gemini_paid: {
    id: 'gemini_paid',
    label: 'Gemini (Paid Tier — Multi-Model)',
    modelId: 'gemini-3.1-flash-lite',
    estimatedCostPer1k: 'Model-dependent',
    privacySummary: 'Paid Cloud Billing required. Choose any supported Gemini model; Free Tier & Gemma on ai.google.dev are blocked.',
    requiresPaidTierConfirmation: true,
    sendsRawImages: true,
    endpointHost: 'generativelanguage.googleapis.com',
  },
  openai_gpt5_nano: {
    id: 'openai_gpt5_nano',
    label: 'OpenAI GPT-5 Nano (strict JSON)',
    modelId: 'gpt-5-nano',
    estimatedCostPer1k: '$0.18–$0.22 / 1k',
    privacySummary: 'API default does not train on payloads; 30-day abuse logs (ZDR available for enterprise).',
    requiresPaidTierConfirmation: false,
    sendsRawImages: true,
    endpointHost: 'api.openai.com',
  },
  local_ocr_only: {
    id: 'local_ocr_only',
    label: 'Local OCR Only (Offline)',
    modelId: 'local-ocr-only-v1',
    estimatedCostPer1k: '$0.00 / 1k',
    privacySummary: '100% on-device. No Photos or text ever leave your phone.',
    requiresPaidTierConfirmation: false,
    sendsRawImages: false,
    endpointHost: 'localhost',
  },
};

export interface EmbeddingPrivacyDescriptor {
  id: EmbeddingProviderId;
  label: string;
  modelId: string;
  estimatedCostPer1k: string;
  requiresPaidTierConfirmation: boolean;
}

export const EMBEDDING_PROVIDER_INFO: Record<EmbeddingProviderId, EmbeddingPrivacyDescriptor> = {
  remote_server: {
    id: 'remote_server',
    label: 'Doc Vault Server (Managed Embeddings)',
    modelId: 'server-managed',
    estimatedCostPer1k: 'Server-managed',
    requiresPaidTierConfirmation: false,
  },
  local_stub: {
    id: 'local_stub',
    label: 'Local Offline Embedder (Hashing Stub / EmbeddingGemma Slot)',
    modelId: 'local-hash-256-v1',
    estimatedCostPer1k: '$0.00 / 1k',
    requiresPaidTierConfirmation: false,
  },
  openai_small: {
    id: 'openai_small',
    label: 'OpenAI text-embedding-3-small (256-dim)',
    modelId: 'text-embedding-3-small',
    estimatedCostPer1k: '$0.01 / 1k',
    requiresPaidTierConfirmation: false,
  },
  gemini_paid: {
    id: 'gemini_paid',
    label: 'Gemini gemini-embedding-001 (Paid, 256-dim)',
    modelId: 'gemini-embedding-001',
    estimatedCostPer1k: '$0.075 / 1k ($0.0375 Batch)',
    requiresPaidTierConfirmation: true,
  },
};

export class PrivacyPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrivacyPolicyError';
  }
}

/**
 * Blocks accidental use of Gemini API Free Tier endpoints (especially `gemma-4-*` on ai.google.dev,
 * which have no paid tier and allow training/human review outside EEA/CH/UK).
 */
export function assertGeminiPaidEndpointAllowed(params: {
  modelId: string;
  paidTierConfirmed: boolean;
  hasApiKey: boolean;
}): void {
  if (!params.hasApiKey) {
    throw new PrivacyPolicyError('Missing Gemini Paid API key.');
  }
  if (/^gemma-4/i.test(params.modelId) || /gemma-3/i.test(params.modelId)) {
    throw new PrivacyPolicyError(
      `Blocked "${params.modelId}" on Google Gemini API: Gemma models are Free-Tier only on ai.google.dev and permit training/human review. Use OpenRouter ZDR / DeepInfra instead.`
    );
  }
  if (!params.paidTierConfirmed) {
    throw new PrivacyPolicyError(
      'Gemini Paid Tier confirmation required. Never send personal documents to Gemini API Free Tier.'
    );
  }
}

function isLocalDevHost(hostname: string): boolean {
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '10.0.2.2' ||
    hostname === '::1'
  ) {
    return true;
  }
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname);
}

export function assertHttpsEndpoint(
  urlStr: string,
  options?: { allowLocalHttp?: boolean }
): void {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new PrivacyPolicyError(`Invalid endpoint URL: ${urlStr}`);
  }
  if (parsed.protocol === 'https:') return;
  if (
    options?.allowLocalHttp &&
    parsed.protocol === 'http:' &&
    isLocalDevHost(parsed.hostname)
  ) {
    return;
  }
  throw new PrivacyPolicyError(
    `Refusing non-HTTPS outbound endpoint for Vault data: ${parsed.protocol}//${parsed.host}`
  );
}

export const OFF_DEVICE_DISCLOSURE_TEXT =
  'Before extracting metadata in the cloud, Doc Vault strips GPS coordinates, camera serials, maker notes, and embedded thumbnails from a temporary resized copy (≤1536 px). Your original Photo stays encrypted on this device, and the temporary copy is deleted immediately after the request completes. Only Paid / Zero Data Retention (ZDR) endpoints are allowed — Gemini API Free Tier is blocked.';
