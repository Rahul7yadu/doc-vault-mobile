import { CURRENT_PROMPT_VERSION, DOC_TYPES } from '../domain/types.ts';

export const EXTRACTION_PROMPT_VERSION = CURRENT_PROMPT_VERSION;

export const EXTRACTION_SYSTEM_PROMPT = `You are a high-precision document digitization engine for a personal document vault.
Extract structured metadata and a verbatim transcription across all provided photos of a single real-world document (e.g., front and back of an ID card, or multi-page bill/receipt).

Strict rules:
1. NEVER guess or hallucinate faded, cut-off, or missing values. Return null for any uncertain field.
2. Preserve the original script in raw_ocr_text (including Devanagari/Hindi, English, or mixed scripts).
3. Put exact totals in integer minor units (e.g., 149950 for ₹1,499.50 or $1,499.50; 500 for ¥500) paired with uppercase ISO-4217 currency code. Return null if no total applies.
4. Dates must be YYYY-MM-DD or null.
5. doc_type must be one of: ${DOC_TYPES.join(', ')} — or null if ambiguous.
6. For ID cards, put only the last 4 characters in metadata.id_number_last4. Never echo full sensitive account/ID numbers into summary or tags.
7. Keep tags concise (3-6 lowercase keywords helpful for searching later).
8. Respond ONLY with valid JSON matching the required schema.`;

export function buildUserExtractionPrompt(params: {
  pageCount: number;
  ocrText?: string;
}): string {
  const parts: string[] = [
    `Analyze this ${params.pageCount}-page document and extract structured fields plus raw_ocr_text.`,
  ];
  if (params.ocrText && params.ocrText.trim().length > 0) {
    parts.push(
      'Supplemental on-device OCR text (may contain layout or character errors; cross-check against the images if provided):',
      params.ocrText.trim().slice(0, 12_000)
    );
  }
  return parts.join('\n\n');
}
