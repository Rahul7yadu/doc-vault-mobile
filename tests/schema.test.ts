import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStrictDocumentJsonSchema,
  parseAndValidateExtraction,
} from '../src/domain/schema.ts';
import { assessReviewStatus } from '../src/domain/heuristics.ts';
import {
  formatMinorUnits,
  minorUnitsToDecimalInput,
  parseMoneyToMinorUnits,
} from '../src/domain/money.ts';

describe('Strict extraction schema & provider JSON Schema', () => {
  it('emits OpenAI strict:true and Gemini Interactions compatible schema', () => {
    const schema = buildStrictDocumentJsonSchema() as {
      additionalProperties: boolean;
      required: string[];
      properties: Record<string, { type?: string | string[]; additionalProperties?: boolean; required?: string[]; properties?: Record<string, unknown> }>;
    };
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(
      [...schema.required].sort(),
      Object.keys(schema.properties).sort()
    );
    const meta = schema.properties.metadata;
    assert.equal(meta.additionalProperties, false);
    assert.deepEqual(
      [...meta.required!].sort(),
      Object.keys(meta.properties!).sort()
    );
  });

  it('validates, strips fences, trims, and deduplicates tags client-side', () => {
    const raw = `\`\`\`json
    {
      "title": "  Apollo Pharmacy Receipt  ",
      "doc_type": "receipt",
      "issuer": "Apollo Pharmacy",
      "doc_date": "2026-12-10",
      "amount_minor_units": 149950,
      "currency": "INR",
      "raw_ocr_text": "Apollo Pharmacy Total Rs 1499.50",
      "metadata": {
        "invoice_number": "INV-99",
        "due_date": null,
        "expiry_date": null,
        "id_number_last4": null,
        "patient_or_holder": null,
        "doctor_name": null,
        "policy_or_warranty_ref": null,
        "serial_number": null,
        "summary": "Medicine purchase",
        "language_codes": ["en", "EN", "hi"],
        "tags": ["pharmacy", "Medicine", "medicine"]
      }
    }
    \`\`\``;

    const res = parseAndValidateExtraction(raw);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.data.title, 'Apollo Pharmacy Receipt');
      assert.deepEqual(res.data.metadata.language_codes, ['en', 'hi']);
      assert.deepEqual(res.data.metadata.tags, ['pharmacy', 'medicine']);
    }
  });

  it('rejects impossible dates, lowercase currency, and float money', () => {
    const bad = JSON.stringify({
      title: 'Test',
      doc_type: 'receipt',
      issuer: 'Shop',
      doc_date: '2026-02-31',
      amount_minor_units: 12.5,
      currency: 'usd',
      raw_ocr_text: 'Shop',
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
        language_codes: [],
        tags: [],
      },
    });
    const res = parseAndValidateExtraction(bad);
    assert.equal(res.ok, false);
  });
});

describe('Deterministic needs_review heuristics', () => {
  it('marks complete receipts as ready and incomplete/mismatched receipts as needs_review', () => {
    const base = {
      title: 'Apollo Pharmacy Receipt',
      doc_type: 'receipt' as const,
      issuer: 'Apollo Pharmacy',
      doc_date: '2026-12-01',
      amount_minor_units: 54000,
      currency: 'INR',
      raw_ocr_text: 'Apollo Pharmacy Tax Invoice Total Rs 540.00 date 2026-12-01',
      metadata: {
        invoice_number: 'AP-1',
        due_date: null,
        expiry_date: null,
        id_number_last4: null,
        patient_or_holder: null,
        doctor_name: null,
        policy_or_warranty_ref: null,
        serial_number: null,
        summary: null,
        language_codes: ['en'],
        tags: ['pharmacy'],
      },
    };
    assert.equal(assessReviewStatus(base).status, 'ready');

    const missingTotal = { ...base, amount_minor_units: null };
    const r2 = assessReviewStatus(missingTotal);
    assert.equal(r2.status, 'needs_review');
    assert.ok(r2.reasons.some((r) => r.toLowerCase().includes('amount')));

    const issuerMismatch = {
      ...base,
      issuer: 'Hallucinated Corp',
    };
    const r3 = assessReviewStatus(issuerMismatch);
    assert.equal(r3.status, 'needs_review');
    assert.ok(r3.reasons.some((r) => r.toLowerCase().includes('ocr')));
  });
});

describe('Exact integer minor-unit money math', () => {
  it('parses without floating-point errors', () => {
    assert.equal(parseMoneyToMinorUnits('1,499.50', 'INR'), 149950);
    assert.equal(parseMoneyToMinorUnits('19.99', 'USD'), 1999);
    assert.equal(parseMoneyToMinorUnits('0.14', 'USD'), 14);
    assert.equal(parseMoneyToMinorUnits('500', 'JPY'), 500);
    assert.equal(parseMoneyToMinorUnits('1.234', 'KWD'), 1234);
    assert.equal(minorUnitsToDecimalInput(149950, 'INR'), '1499.50');
    assert.equal(minorUnitsToDecimalInput(500, 'JPY'), '500');
    assert.ok(formatMinorUnits(149950, 'INR').includes('1,499.50'));
  });
});
