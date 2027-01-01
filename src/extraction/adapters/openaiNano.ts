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
 * OpenAI `gpt-5-nano` adapter (~$0.18–$0.22 / 1,000 photos excl. reasoning tokens).
 * Uses `strict: true` JSON Schema (`additionalProperties: false`, every key in `required`,
 * optional fields as nullable type unions `["string", "null"]`).
 */

export const OPENAI_CHAT_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
export const OPENAI_DEFAULT_MODEL = 'gpt-5-nano';

export interface OpenAiNanoConfig {
  apiKey: string;
  modelId?: string;
  fetchImpl?: typeof fetch;
}

export class OpenAiNanoAdapter implements ExtractionAdapter {
  readonly providerId = 'openai_gpt5_nano' as const;
  readonly modelId: string;
  readonly requiresNetwork = true;
  readonly sendsRawImages = true;

  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: OpenAiNanoConfig) {
    this.apiKey = config.apiKey;
    this.modelId = config.modelId ?? OPENAI_DEFAULT_MODEL;
    this.fetchImpl = config.fetchImpl ?? fetch;
    assertHttpsEndpoint(OPENAI_CHAT_ENDPOINT);
  }

  async extract(request: ExtractionRequest): Promise<ExtractionResponse> {
    if (!this.apiKey) {
      throw new Error('Missing OpenAI API key.');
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
      userContent.push({
        type: 'image_url',
        image_url: {
          url: `data:${img.mimeType};base64,${bytesToBase64(img.bytes)}`,
          detail: 'high',
        },
      });
    }

    const body = {
      model: this.modelId,
      max_completion_tokens: 2048,
      reasoning_effort: 'minimal',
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

    const res = await this.fetchImpl(OPENAI_CHAT_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = new Error(
        `OpenAI extraction failed (HTTP ${res.status}): ${errText.slice(0, 300)}`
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
        completion_tokens_details?: { reasoning_tokens?: number };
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
            reasoningTokens:
              json.usage.completion_tokens_details?.reasoning_tokens ?? 0,
          }
        : undefined,
      latencyMs: Date.now() - start,
    };
  }
}
