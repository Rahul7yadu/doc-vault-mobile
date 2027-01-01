import { bytesToBase64 } from '../../crypto/bytes.ts';
import {
  buildStrictDocumentJsonSchema,
  parseAndValidateExtraction,
} from '../../domain/schema.ts';
import { assertHttpsEndpoint } from '../../security/privacy.ts';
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
 * Default Extraction Adapter: Gemma 4 26B A4B MoE via OpenRouter ZDR or DeepInfra.
 * Estimated cost: ~$0.14–$0.18 / 1,000 single-page photos (~1–2 MP).
 * Explicitly requests `provider: { zdr: true, data_collection: 'deny' }` on OpenRouter
 * and disables reasoning tokens to prevent surprise output-token cost spikes.
 */

export const OPENROUTER_DEFAULT_ENDPOINT =
  'https://openrouter.ai/api/v1/chat/completions';
export const OPENROUTER_DEFAULT_MODEL = 'google/gemma-4-26b-a4b-it';

export interface OpenRouterGemmaConfig {
  apiKey: string;
  endpointUrl?: string;
  modelId?: string;
  fetchImpl?: typeof fetch;
  /** True when targeting OpenRouter (adds ZDR routing filter). */
  useOpenRouterZdr?: boolean;
}

export class OpenRouterGemmaAdapter implements ExtractionAdapter {
  readonly providerId = 'openrouter_gemma4' as const;
  readonly modelId: string;
  readonly requiresNetwork = true;
  readonly sendsRawImages = true;

  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly useOpenRouterZdr: boolean;

  constructor(config: OpenRouterGemmaConfig) {
    this.apiKey = config.apiKey;
    this.endpointUrl = config.endpointUrl ?? OPENROUTER_DEFAULT_ENDPOINT;
    this.modelId = config.modelId ?? OPENROUTER_DEFAULT_MODEL;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.useOpenRouterZdr =
      config.useOpenRouterZdr ?? this.endpointUrl.includes('openrouter.ai');
    assertHttpsEndpoint(this.endpointUrl);
  }

  async extract(request: ExtractionRequest): Promise<ExtractionResponse> {
    if (!this.apiKey) {
      throw new Error('Missing OpenRouter/DeepInfra API key.');
    }
    const start = Date.now();
    const userContent: Array<Record<string, unknown>> = [
      {
        type: 'text',
        text: buildUserExtractionPrompt({
          pageCount: request.images.length,
          ocrText: request.ocrText,
        }),
      },
    ];

    for (const img of request.images) {
      const b64 = bytesToBase64(img.bytes);
      userContent.push({
        type: 'image_url',
        image_url: {
          url: `data:${img.mimeType};base64,${b64}`,
        },
      });
    }

    const body: Record<string, unknown> = {
      model: this.modelId,
      temperature: 0,
      max_tokens: 2048,
      messages: [
        { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'doc_vault_extraction',
          strict: true,
          schema: buildStrictDocumentJsonSchema(),
        },
      },
    };

    if (this.useOpenRouterZdr) {
      body.provider = {
        zdr: true,
        data_collection: 'deny',
        require_parameters: true,
      };
      body.reasoning = { enabled: false };
    }

    const res = await this.fetchImpl(this.endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'X-Title': 'Doc Vault',
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(
        `Gemma 4 extraction failed (HTTP ${res.status}): ${errText.slice(0, 300)}`
      ) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }

    const json = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
      };
    };

    const rawText = json.choices?.[0]?.message?.content ?? '';
    const validated = parseAndValidateExtraction(rawText);
    if (!validated.ok) {
      throw new Error(validated.error);
    }

    return {
      payload: validated.data,
      modelId: json.model ?? this.modelId,
      providerId: this.providerId,
      promptVersion: EXTRACTION_PROMPT_VERSION,
      usage: json.usage
        ? {
            inputTokens: json.usage.prompt_tokens ?? 0,
            outputTokens: json.usage.completion_tokens ?? 0,
          }
        : undefined,
      latencyMs: Date.now() - start,
    };
  }
}
