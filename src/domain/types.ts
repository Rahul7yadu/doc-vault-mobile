/**
 * Canonical domain types for Doc Vault.
 * Vocabulary strictly follows CONTEXT.md:
 * - Document: distinct real-world paper or card stored in the Vault (1:N with Photos)
 * - Photo: raw picture captured or imported for a Document (e.g., front/back of an ID)
 * - Vault: user's private, encrypted, searchable collection of Documents
 * - Capture: taking a new Photo directly inside the app
 * - Import: bringing an existing Photo in from the gallery or share sheet
 */

export const DOC_TYPES = [
  'receipt',
  'bill',
  'id_card',
  'prescription',
  'warranty',
  'certificate',
  'letter',
  'note',
] as const;

export type DocType = (typeof DOC_TYPES)[number];

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  receipt: 'Receipt',
  bill: 'Bill',
  id_card: 'ID Card',
  prescription: 'Prescription',
  warranty: 'Warranty',
  certificate: 'Certificate',
  letter: 'Letter',
  note: 'Note',
};

export const DOCUMENT_STATUSES = [
  'pending',
  'processing',
  'ready',
  'needs_review',
  'failed',
  'missing_media',
] as const;

export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const PHOTO_ROLES = ['page', 'front', 'back', 'attachment'] as const;
export type PhotoRole = (typeof PHOTO_ROLES)[number];

export const SOURCE_ORIGINS = ['capture', 'gallery_import', 'share_sheet'] as const;
export type SourceOrigin = (typeof SOURCE_ORIGINS)[number];

export const JOB_TYPES = [
  'preprocess',
  'ocr',
  'extract_meta',
  'embed',
  'reextract',
] as const;
export type JobType = (typeof JOB_TYPES)[number];

export const JOB_STATES = [
  'queued',
  'running',
  'succeeded',
  'failed_retryable',
  'failed_permanent',
] as const;
export type JobState = (typeof JOB_STATES)[number];

export const FIELD_SOURCES = ['ai', 'ocr', 'user'] as const;
export type FieldSource = (typeof FIELD_SOURCES)[number];

export const EXTRACTION_PROVIDERS = [
  'remote_server',
  'openrouter_gemma4',
  'gemini_paid',
  'openai_gpt5_nano',
  'local_ocr_only',
] as const;
export type ExtractionProviderId = (typeof EXTRACTION_PROVIDERS)[number];

export const EMBEDDING_PROVIDERS = [
  'remote_server',
  'local_stub',
  'openai_small',
  'gemini_paid',
] as const;
export type EmbeddingProviderId = (typeof EMBEDDING_PROVIDERS)[number];

export interface DocumentRow {
  id: number;
  uuid: string;
  status: DocumentStatus;
  title: string;
  doc_type: DocType | null;
  issuer: string | null;
  doc_date: string | null; // ISO-8601 'YYYY-MM-DD'
  amount_minor_units: number | null; // Exact integer cents/paise
  currency: string | null; // ISO-4217 e.g. 'INR', 'USD'
  raw_ocr_text: string;
  user_notes: string;
  metadata_json: string;
  schema_version: number;
  extraction_model_id: string | null;
  prompt_version: string | null;
  embedding_model_id: string | null;
  user_verified_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
  invoice_number?: string | null; // VIRTUAL generated column
}

export interface DocumentPhotoRow {
  id: number;
  uuid: string;
  document_id: number;
  page_order: number;
  role: PhotoRole;
  vault_key: string; // Relative key ONLY: media/<doc_uuid>/<photo_uuid>.enc
  thumb_key: string; // Relative key ONLY: thumbs/<doc_uuid>/<photo_uuid>.thumb.enc
  mime_type: string;
  width_px: number;
  height_px: number;
  byte_size: number; // Plaintext byte length
  sha256: string; // Lowercase hex SHA-256 of canonical plaintext bytes
  perceptual_hash: string | null; // 64-bit dHash hex string (avoids JS 53-bit precision loss)
  enc_key_version: number;
  enc_nonce: Uint8Array;
  source_origin: SourceOrigin;
  source_external_uri: string | null; // Provenance ONLY; never primary link
  captured_at_ms: number | null;
  ingested_at_ms: number;
  missing_media: number; // 0 | 1 flag set by orphan sweep if file is absent
}

export interface ExtractedFieldRow {
  id: number;
  document_id: number;
  field_key: string;
  value_text: string | null;
  value_num: number | null;
  value_int: number | null;
  confidence: number | null;
  source: FieldSource;
  user_overridden: number; // 0 | 1
  model_id: string | null;
  updated_at_ms: number;
}

export interface ProcessingJobRow {
  id: number;
  document_id: number;
  job_type: JobType;
  state: JobState;
  attempts: number;
  max_attempts: number;
  next_run_at_ms: number;
  last_error: string | null;
  idempotency_key: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface MediaDeletionRow {
  vault_key: string;
  queued_at_ms: number;
}

export interface DocumentWithPhotos extends DocumentRow {
  photos: DocumentPhotoRow[];
  fields: ExtractedFieldRow[];
}

export interface DuplicateMatch {
  matchType: 'exact' | 'near';
  documentId: number;
  documentUuid: string;
  title: string;
  photoUuid: string;
  hammingDistance: number;
}

export interface SearchFilter {
  query?: string;
  docType?: DocType | null;
  dateFrom?: string | null; // ISO 'YYYY-MM-DD'
  dateTo?: string | null; // ISO 'YYYY-MM-DD'
  issuer?: string | null;
  minAmountMinor?: number | null;
  maxAmountMinor?: number | null;
  status?: DocumentStatus | null;
  limit?: number;
}

export interface SearchHit {
  document: DocumentRow;
  thumbKey: string | null;
  thumbDocUuid: string | null;
  thumbPhotoUuid: string | null;
  snippet: string | null;
  rrfScore: number;
  ftsRank: number | null;
  vecRank: number | null;
  matchSource: 'hybrid' | 'keyword' | 'semantic' | 'filter';
}

export interface PendingSuggestion {
  fieldKey: string;
  currentValue: string | null;
  suggestedValue: string | null;
  modelId: string;
  detectedAtMs: number;
}

export const CURRENT_SCHEMA_VERSION = 1;
export const CURRENT_PROMPT_VERSION = 'v1.0.0';
export const DEFAULT_EMBEDDING_DIM = 256;
