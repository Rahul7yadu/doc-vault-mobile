import { bytesToBase64 } from '../../crypto/bytes.ts';
import {
  buildStrictDocumentJsonSchema,
  parseAndValidateExtraction,
} from '../../domain/schema.ts';
import {
  assertGeminiPaidEndpointAllowed,
  assertHttpsEndpoint,
} from '../../security/privacy.ts';
import {
  buildUserExtractionPrompt,
  EXTRACTION_PROMPT_VERSION,
  EXTRACTION_SYSTEM_PROMPT,
} from '../prompts.ts';
import type {
  ExtractionAdapter,
  ExtractionRequest,
  ExtractionResponse,
} from '../types.ts';

/**
 * Gemini 3.1 Flash-Lite via the modern Interactions API (May 2026+):
 * - Endpoint: POST https://generativelanguage.googleapis.com/v1beta/interactions
 * - Header:   Api-Revision: 2026-05-20
 * - Output:   response_format: { type: 'text', mime_type: 'application/json', schema }
 * - Vision:   per-content-item `resolution: 'medium' | 'high'` (560 / 1120 tokens)
 * - Privacy:  HARD-BLOCKED unless paidTierConfirmed === true (never Free Tier for PII!)
 *             and blocks gemma-3/gemma-4 on ai.google.dev (Free-Tier only).
 */

export const GEMINI_INTERACTIONS_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta/interactions';
export const GEMINI_API_REVISION = '2026-05-20';
export const GEMINI_DEFAULT_MODEL = 'gemini-3.1-flash-lite';

export interface GeminiModelOption {
  id: string;
  label: string;
  description: string;
}

export const GEMINI_MODEL_OPTIONS: readonly GeminiModelOption[] = [
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash-Lite',
    description: 'Default • Fastest & lowest cost',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    description: 'Newer lightweight multimodal extraction',
  },
  {
    id: 'gemini-3.6-flash',
    label: 'Gemini 3.6 Flash',
    description: 'Stronger accuracy on dense receipts & forms',
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    description: 'Latest Flash model • Best Flash quality',
  },
  {
    id: 'gemini-3.1-pro-preview',
    label: 'Gemini 3.1 Pro Preview',
    description: 'High reasoning for complex multi-page docs',
  },
  {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite',
    description: 'Legacy low-cost Flash-Lite',
  },
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    description: 'Legacy balanced Flash',
  },
  {
    id: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    description: 'Legacy Pro quality',
  },
] as const;

export interface GeminiPaidConfig {
  apiKey: string;
  paidTierConfirmed: boolean;
  modelId?: string;
  fetchImpl?: typeof fetch;
}

export class GeminiPaidAdapter implements ExtractionAdapter {
  readonly providerId = 'gemini_paid' as const;
  readonly modelId: string;
  readonly requiresNetwork = true;
  readonly sendsRawImages = true;

  private readonly apiKey: string;
  private readonly paidTierConfirmed: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(config: GeminiPaidConfig) {
    this.apiKey = config.apiKey;
    this.paidTierConfirmed = config.paidTierConfirmed;
    this.modelId = config.modelId?.trim() || GEMINI_DEFAULT_MODEL;
    this.fetchImpl = config.fetchImpl ?? fetch;

    assertHttpsEndpoint(GEMINI_INTERACTIONS_ENDPOINT);
    assertGeminiPaidEndpointAllowed({
      modelId: this.modelId,
      paidTierConfirmed: this.paidTierConfirmed,
      hasApiKey: Boolean(this.apiKey),
    });
  }

  async extract(request: ExtractionRequest): Promise<ExtractionResponse> {
    // Re-verify privacy guard before every outbound request
    assertGeminiPaidEndpointAllowed({
      modelId: this.modelId,
      paidTierConfirmed: this.paidTierConfirmed,
      hasApiKey: Boolean(this.apiKey),
    });

    const start = Date.now();
    const input: Array<Record<string, unknown>> = [
      {
        type: 'text',
        text: `${EXTRACTION_SYSTEM_PROMPT}\n\n${buildUserExtractionPrompt({
          pageCount: request.images.length,
          ocrText: request.ocrText,
        })}`,
      },
    ];

    const resolution = request.mediaResolution ?? 'medium';
    for (const img of request.images) {
      input.push({
        type: 'image',
        data: bytesToBase64(img.bytes),
        mime_type: img.mimeType,
        resolution,
      });
    }

    const body = {
      model: this.modelId,
      input,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: buildStrictDocumentJsonSchema(),
      },
      generation_config: {
        temperature: 0,
        max_output_tokens: 2048,
      },
    };

    const res = await this.fetchImpl(GEMINI_INTERACTIONS_ENDPOINT, {
      method: 'POST',
      headers: {
        'x-goog-api-key': this.apiKey,
        'Content-Type': 'application/json',
        'Api-Revision': GEMINI_API_REVISION,
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(
        `Gemini Paid extraction failed (HTTP ${res.status}): ${errText.slice(0, 300)}`
      ) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }

    const json = (await res.json()) as {
      output_text?: string;
      outputs?: Array<{ type?: string; text?: string }>;
      steps?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
      usage?: {
        total_input_tokens?: number;
        total_output_tokens?: number;
        total_thought_tokens?: number;
      };
    };

    const rawText =
      json.output_text ??
      json.outputs?.find((o) => o.type === 'text')?.text ??
      json.steps?.[json.steps.length - 1]?.content?.find((c) => c.type === 'text')?.text ??
      '';

    const validated = parseAndValidateExtraction(rawText);
    if (!validated.ok) {
      throw new Error(validated.error);
    }

    return {
      payload: validated.data,
      modelId: this.modelId,
      providerId: this.providerId,
      promptVersion: EXTRACTION_PROMPT_VERSION,
      usage: json.usage
        ? {
            inputTokens: json.usage.total_input_tokens ?? 0,
            outputTokens: json.usage.total_output_tokens ?? 0,
            reasoningTokens: json.usage.total_thought_tokens ?? 0,
          }
        : undefined,
      latencyMs: Date.now() - start,
    };
  }
}
