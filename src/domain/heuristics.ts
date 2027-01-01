import { isValidIsoDate, type ExtractedDocumentPayload } from './schema.ts';
import type { DocumentStatus } from './types.ts';

export interface ReviewAssessment {
  status: Extract<DocumentStatus, 'ready' | 'needs_review'>;
  reasons: string[];
}

/**
 * Deterministic needs_review heuristics (ADR-0005 / mvp-spec §7.1).
 * Never rely on uncalibrated LLM self-reported confidence scores.
 */
export function assessReviewStatus(
  extracted: ExtractedDocumentPayload,
  options?: { nowMs?: number }
): ReviewAssessment {
  const reasons: string[] = [];
  const now = new Date(options?.nowMs ?? Date.now());
  const maxReasonableDate = new Date(now.getTime() + 366 * 24 * 60 * 60 * 1000);

  if (!extracted.title) {
    reasons.push('Missing document title');
  }
  if (!extracted.doc_type) {
    reasons.push('Ambiguous document type');
  }
  if (extracted.raw_ocr_text.trim().length < 10) {
    reasons.push('Very little legible text detected');
  }

  // Receipt / bill require issuer + amount + currency to be considered fully ready
  if (extracted.doc_type === 'receipt' || extracted.doc_type === 'bill') {
    if (!extracted.issuer) reasons.push('Missing issuer/merchant name');
    if (extracted.amount_minor_units === null) reasons.push('Missing total amount');
    if (extracted.amount_minor_units !== null && !extracted.currency) {
      reasons.push('Amount present without currency code');
    }
    if (!extracted.doc_date) reasons.push('Missing document date');
  }

  // Cross-field currency consistency
  if (extracted.currency && extracted.amount_minor_units === null) {
    reasons.push('Currency detected without an amount');
  }

  // Sanity check date not implausibly old or far in the future
  if (extracted.doc_date) {
    if (!isValidIsoDate(extracted.doc_date)) {
      reasons.push('Invalid document date format');
    } else {
      const parsed = new Date(`${extracted.doc_date}T00:00:00Z`);
      if (parsed.getUTCFullYear() < 1950 || parsed.getTime() > maxReasonableDate.getTime()) {
        reasons.push(`Unusual document date (${extracted.doc_date})`);
      }
    }
  }

  // Basic OCR sanity check: issuer should appear (loosely) in OCR text when OCR is long enough
  if (extracted.issuer && extracted.raw_ocr_text.trim().length >= 30) {
    const normalizedOcr = extracted.raw_ocr_text.toLowerCase();
    const issuerTokens = extracted.issuer
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 3);
    if (
      issuerTokens.length > 0 &&
      !issuerTokens.some((tok) => normalizedOcr.includes(tok))
    ) {
      reasons.push('Issuer name not matched in OCR transcription');
    }
  }

  return {
    status: reasons.length > 0 ? 'needs_review' : 'ready',
    reasons,
  };
}
