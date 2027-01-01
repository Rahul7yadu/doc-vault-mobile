/**
 * Exact SQLite DDL and connection initialization sequence (ADR-0002, ADR-0005, mvp-spec §6).
 */

export const SQLITE_INIT_PRAGMAS_AFTER_KEY = [
  'PRAGMA journal_mode = WAL;',
  'PRAGMA synchronous = NORMAL;',
  'PRAGMA foreign_keys = ON;',
  'PRAGMA busy_timeout = 5000;',
] as const;

/**
 * Formats a raw 256-bit key (32 bytes = 64 hex chars) as SQLCipher's x'...' literal
 * to bypass PBKDF2 derivation on an already high-entropy hardware-wrapped key.
 */
export function buildSqlCipherKeyPragma(keyHex64: string): string {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex64)) {
    throw new Error('SQLCipher raw key must be exactly 64 hex characters (256-bit)');
  }
  return `PRAGMA key = "x'${keyHex64.toLowerCase()}'";`;
}

export const CORE_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS vault_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid                TEXT    NOT NULL UNIQUE,
    status              TEXT    NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','processing','ready','needs_review','failed','missing_media')),
    title               TEXT    NOT NULL DEFAULT '',
    doc_type            TEXT,
    issuer              TEXT,
    doc_date            TEXT,
    amount_minor_units  INTEGER,
    currency            TEXT,
    raw_ocr_text        TEXT    NOT NULL DEFAULT '',
    user_notes          TEXT    NOT NULL DEFAULT '',
    metadata_json       TEXT    NOT NULL DEFAULT '{}',
    schema_version      INTEGER NOT NULL DEFAULT 1,
    extraction_model_id TEXT,
    prompt_version      TEXT,
    embedding_model_id  TEXT,
    user_verified_at_ms INTEGER,
    created_at_ms       INTEGER NOT NULL,
    updated_at_ms       INTEGER NOT NULL,
    invoice_number      TEXT GENERATED ALWAYS AS (json_extract(metadata_json, '$.invoice_number')) VIRTUAL
);

CREATE INDEX IF NOT EXISTS idx_docs_status  ON documents(status);
CREATE INDEX IF NOT EXISTS idx_docs_type_dt ON documents(doc_type, doc_date DESC);
CREATE INDEX IF NOT EXISTS idx_docs_issuer  ON documents(issuer);
CREATE INDEX IF NOT EXISTS idx_docs_invoice ON documents(invoice_number) WHERE invoice_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS document_photos (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid                TEXT    NOT NULL UNIQUE,
    document_id         INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_order          INTEGER NOT NULL DEFAULT 0,
    role                TEXT    NOT NULL DEFAULT 'page'
                        CHECK (role IN ('page','front','back','attachment')),
    vault_key           TEXT    NOT NULL UNIQUE,
    thumb_key           TEXT    NOT NULL UNIQUE,
    mime_type           TEXT    NOT NULL,
    width_px            INTEGER NOT NULL,
    height_px           INTEGER NOT NULL,
    byte_size           INTEGER NOT NULL,
    sha256              TEXT    NOT NULL,
    perceptual_hash     TEXT,
    enc_key_version     INTEGER NOT NULL DEFAULT 1,
    enc_nonce           BLOB    NOT NULL,
    source_origin       TEXT    NOT NULL DEFAULT 'capture'
                        CHECK (source_origin IN ('capture','gallery_import','share_sheet')),
    source_external_uri TEXT,
    captured_at_ms      INTEGER,
    ingested_at_ms      INTEGER NOT NULL,
    missing_media       INTEGER NOT NULL DEFAULT 0 CHECK (missing_media IN (0,1)),
    UNIQUE(document_id, page_order)
);

CREATE INDEX IF NOT EXISTS idx_photos_doc    ON document_photos(document_id, page_order);
CREATE INDEX IF NOT EXISTS idx_photos_sha256 ON document_photos(sha256);

CREATE TABLE IF NOT EXISTS extracted_fields (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    field_key       TEXT    NOT NULL,
    value_text      TEXT,
    value_num       REAL,
    value_int       INTEGER,
    confidence      REAL,
    source          TEXT    NOT NULL DEFAULT 'ai'
                    CHECK (source IN ('ai','ocr','user')),
    user_overridden INTEGER NOT NULL DEFAULT 0 CHECK (user_overridden IN (0,1)),
    model_id        TEXT,
    updated_at_ms   INTEGER NOT NULL,
    UNIQUE(document_id, field_key)
);

CREATE INDEX IF NOT EXISTS idx_fields_doc ON extracted_fields(document_id);

CREATE TABLE IF NOT EXISTS processing_jobs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    job_type        TEXT    NOT NULL
                    CHECK (job_type IN ('preprocess','ocr','extract_meta','embed','reextract')),
    state           TEXT    NOT NULL DEFAULT 'queued'
                    CHECK (state IN ('queued','running','succeeded','failed_retryable','failed_permanent')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    max_attempts    INTEGER NOT NULL DEFAULT 5,
    next_run_at_ms  INTEGER NOT NULL,
    last_error      TEXT,
    idempotency_key TEXT    NOT NULL UNIQUE,
    created_at_ms   INTEGER NOT NULL,
    updated_at_ms   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_due ON processing_jobs(state, next_run_at_ms);

CREATE TABLE IF NOT EXISTS media_deletions (
    vault_key    TEXT    PRIMARY KEY,
    queued_at_ms INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
    title,
    doc_type,
    issuer,
    raw_ocr_text,
    user_notes,
    metadata_json,
    content='documents',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS documents_ai AFTER INSERT ON documents BEGIN
    INSERT INTO documents_fts(rowid, title, doc_type, issuer, raw_ocr_text, user_notes, metadata_json)
    VALUES (new.id, new.title, new.doc_type, new.issuer, new.raw_ocr_text, new.user_notes, new.metadata_json);
END;

CREATE TRIGGER IF NOT EXISTS documents_ad AFTER DELETE ON documents BEGIN
    INSERT INTO documents_fts(documents_fts, rowid, title, doc_type, issuer, raw_ocr_text, user_notes, metadata_json)
    VALUES ('delete', old.id, old.title, old.doc_type, old.issuer, old.raw_ocr_text, old.user_notes, old.metadata_json);
END;

CREATE TRIGGER IF NOT EXISTS documents_au AFTER UPDATE ON documents BEGIN
    INSERT INTO documents_fts(documents_fts, rowid, title, doc_type, issuer, raw_ocr_text, user_notes, metadata_json)
    VALUES ('delete', old.id, old.title, old.doc_type, old.issuer, old.raw_ocr_text, old.user_notes, old.metadata_json);
    INSERT INTO documents_fts(rowid, title, doc_type, issuer, raw_ocr_text, user_notes, metadata_json)
    VALUES (new.id, new.title, new.doc_type, new.issuer, new.raw_ocr_text, new.user_notes, new.metadata_json);
END;

-- Portable fallback vector table used when native sqlite-vec vec0 is unavailable (e.g., Node tests)
CREATE TABLE IF NOT EXISTS documents_vec_fallback (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    embedding   BLOB    NOT NULL,
    dim         INTEGER NOT NULL,
    model_id    TEXT    NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
`;

export function buildVec0Ddl(dim: number): string {
  if (!Number.isInteger(dim) || dim <= 0 || dim > 4096) {
    throw new Error(`Invalid vector dimension: ${dim}`);
  }
  return `
CREATE VIRTUAL TABLE IF NOT EXISTS documents_vec USING vec0(
    document_id INTEGER PRIMARY KEY,
    embedding   FLOAT[${dim}] distance_metric=cosine
);
`;
}

export const FTS_INTEGRITY_CHECK_SQL =
  "INSERT INTO documents_fts(documents_fts) VALUES ('integrity-check');";
export const FTS_REBUILD_SQL =
  "INSERT INTO documents_fts(documents_fts) VALUES ('rebuild');";
