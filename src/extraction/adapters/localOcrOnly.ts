import { parseMoneyToMinorUnits } from '../../domain/money.ts';
import type { ExtractedDocumentPayload } from '../../domain/schema.ts';
import { EXTRACTION_PROMPT_VERSION } from '../prompts.ts';
import type {
  ExtractionAdapter,
  ExtractionRequest,
  ExtractionResponse,
} from '../types.ts';

/**
 * 100% offline OCR-only fallback adapter.
 * Performs conservative regex extraction (ISO dates, common totals) on raw OCR text
 * without guessing ambiguous fields — anything missing stays null and routes to needs_review.
 */
export class LocalOcrOnlyAdapter implements ExtractionAdapter {
  readonly providerId = 'local_ocr_only' as const;
  readonly modelId = 'local-ocr-only-v1';
  readonly requiresNetwork = false;
  readonly sendsRawImages = false;

  async extract(request: ExtractionRequest): Promise<ExtractionResponse> {
    const start = Date.now();
    const text = (request.ocrText ?? '').trim();

    const dateMatch = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(text);
    const amountMatch = /(?:total|amount|grand total|payable)[:\s]*(?:₹|rs\.?|inr|\$|usd|€|eur)?\s*([\d,]+\.\d{2})/i.exec(
      text
    );

    let currency: string | null = null;
    if (/₹|\brs\.?\b|\binr\b/i.test(text)) currency = 'INR';
    else if (/\$|\busd\b/i.test(text)) currency = 'USD';
    else if (/€|\beur\b/i.test(text)) currency = 'EUR';

    const amountMinor = amountMatch
      ? parseMoneyToMinorUnits(amountMatch[1], currency ?? 'USD')
      : null;

    const firstLine = text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length >= 3 && l.length <= 80);

    const payload: ExtractedDocumentPayload = {
      title: firstLine ?? null,
      doc_type: amountMinor !== null ? 'receipt' : null,
      issuer: null,
      doc_date: dateMatch ? dateMatch[1] : null,
      amount_minor_units: amountMinor,
      currency: amountMinor !== null ? currency : null,
      raw_ocr_text: text,
      metadata: {
        invoice_number: null,
        due_date: null,
        expiry_date: null,
        id_number_last4: null,
        patient_or_holder: null,
        doctor_name: null,
        policy_or_warranty_ref: null,
        serial_number: null,
        summary: null,
        language_codes: /[\u0900-\u097F]/.test(text) ? ['hi'] : text ? ['en'] : [],
        tags: [],
      },
    };

    return {
      payload,
      modelId: this.modelId,
      providerId: this.providerId,
      promptVersion: EXTRACTION_PROMPT_VERSION,
      latencyMs: Date.now() - start,
      usedFallback: true,
    };
  }
}
