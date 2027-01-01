import { z } from 'zod';
import { DOC_TYPES } from './types.ts';

/**
 * Strict client-side extraction schema & provider JSON Schema definitions.
 * Enforces constraints that cloud decoders ignore (e.g. Gemini Interactions API ignores
 * minLength, maxLength, minProperties, maxProperties, uniqueItems, contains).
 */

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_CURRENCY_RE = /^[A-Z]{3}$/;

export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

const nullableTrimmed = (maxLen: number) =>
  z
    .string()
    .nullable()
    .transform((v) => {
      if (v === null) return null;
      const t = v.trim();
      return t.length === 0 ? null : t.slice(0, maxLen);
    });

export const ExtractedMetadataSchema = z.object({
  invoice_number: nullableTrimmed(80),
  due_date: nullableTrimmed(10).refine(
    (v) => v === null || isValidIsoDate(v),
    'due_date must be a valid YYYY-MM-DD date or null'
  ),
  expiry_date: nullableTrimmed(10).refine(
    (v) => v === null || isValidIsoDate(v),
    'expiry_date must be a valid YYYY-MM-DD date or null'
  ),
  id_number_last4: nullableTrimmed(16),
  patient_or_holder: nullableTrimmed(120),
  doctor_name: nullableTrimmed(120),
  policy_or_warranty_ref: nullableTrimmed(80),
  serial_number: nullableTrimmed(80),
  summary: nullableTrimmed(400),
  language_codes: z
    .array(z.string().trim().min(2).max(16))
    .max(8)
    .transform((arr) => Array.from(new Set(arr.map((s) => s.toLowerCase())))),
  tags: z
    .array(z.string().trim().min(1).max(40))
    .max(12)
    .transform((arr) => Array.from(new Set(arr.map((s) => s.toLowerCase())))),
});

export const ExtractedDocumentSchema = z.object({
  title: nullableTrimmed(160),
  doc_type: z.enum(DOC_TYPES).nullable(),
  issuer: nullableTrimmed(160),
  doc_date: nullableTrimmed(10).refine(
    (v) => v === null || isValidIsoDate(v),
    'doc_date must be a valid YYYY-MM-DD date or null'
  ),
  amount_minor_units: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER)
    .nullable(),
  currency: nullableTrimmed(3).refine(
    (v) => v === null || ISO_CURRENCY_RE.test(v),
    'currency must be ISO-4217 uppercase 3-letter code or null'
  ),
  raw_ocr_text: z.string().max(50_000),
  metadata: ExtractedMetadataSchema,
});

export type ExtractedDocumentPayload = z.infer<typeof ExtractedDocumentSchema>;

/**
 * Strips markdown code fences and parses + strictly validates raw model text.
 * Returns normalized payload or structured error messages.
 */
export function parseAndValidateExtraction(rawText: string):
  | { ok: true; data: ExtractedDocumentPayload }
  | { ok: false; error: string } {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON returned by model: ${(err as Error).message}`,
    };
  }

  const result = ExtractedDocumentSchema.safeParse(parsedJson);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    return { ok: false, error: `Schema validation failed: ${issues}` };
  }

  // Cross-field guardrail: amount without currency or vice versa is kept, handled by heuristics.
  return { ok: true, data: result.data };
}

/**
 * Canonical JSON Schema compliant with BOTH:
 * - Gemini Interactions API (response_format: { type: 'text', mime_type: 'application/json', schema })
 * - OpenAI strict: true (additionalProperties: false on every object, every key in required, nullable via union)
 */
export function buildStrictDocumentJsonSchema(): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      'title',
      'doc_type',
      'issuer',
      'doc_date',
      'amount_minor_units',
      'currency',
      'raw_ocr_text',
      'metadata',
    ],
    properties: {
      title: {
        type: ['string', 'null'],
        description:
          'Concise human-readable title (e.g. "Apollo Pharmacy Receipt"). Return null if unreadable.',
      },
      doc_type: {
        type: ['string', 'null'],
        enum: [...DOC_TYPES, null],
        description: 'Document category or null if ambiguous.',
      },
      issuer: {
        type: ['string', 'null'],
        description:
          'Merchant, hospital, utility provider, bank, or issuing authority. Return null rather than guessing.',
      },
      doc_date: {
        type: ['string', 'null'],
        description: 'Primary document date in YYYY-MM-DD format, or null if missing/faded.',
      },
      amount_minor_units: {
        type: ['integer', 'null'],
        description:
          'Total amount in exact integer minor units (e.g. 149950 for 1499.50). Null if no total applies.',
      },
      currency: {
        type: ['string', 'null'],
        description: 'Uppercase ISO-4217 currency code (e.g. INR, USD, EUR), or null.',
      },
      raw_ocr_text: {
        type: 'string',
        description:
          'Complete verbatim transcription of legible text across all pages, preserving original script (e.g. Devanagari, Latin).',
      },
      metadata: {
        type: 'object',
        additionalProperties: false,
        required: [
          'invoice_number',
          'due_date',
          'expiry_date',
          'id_number_last4',
          'patient_or_holder',
          'doctor_name',
          'policy_or_warranty_ref',
          'serial_number',
          'summary',
          'language_codes',
          'tags',
        ],
        properties: {
          invoice_number: { type: ['string', 'null'] },
          due_date: { type: ['string', 'null'], description: 'YYYY-MM-DD or null' },
          expiry_date: { type: ['string', 'null'], description: 'YYYY-MM-DD or null' },
          id_number_last4: {
            type: ['string', 'null'],
            description: 'Only last 4 characters of sensitive ID numbers if present, else null.',
          },
          patient_or_holder: { type: ['string', 'null'] },
          doctor_name: { type: ['string', 'null'] },
          policy_or_warranty_ref: { type: ['string', 'null'] },
          serial_number: { type: ['string', 'null'] },
          summary: { type: ['string', 'null'] },
          language_codes: {
            type: 'array',
            items: { type: 'string' },
            description: 'BCP-47 language codes detected, e.g. ["en", "hi"].',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: '3 to 6 short lowercase search tags.',
          },
        },
      },
    },
  };
}
