import { float32ToBytes, generateUuidV4 } from '../crypto/bytes.ts';
import {
  DEFAULT_NEAR_DUPLICATE_HAMMING_THRESHOLD,
  hammingDistanceHex64,
} from '../crypto/hash.ts';
import { assessReviewStatus } from '../domain/heuristics.ts';
import type { ExtractedDocumentPayload } from '../domain/schema.ts';
import {
  CURRENT_PROMPT_VERSION,
  CURRENT_SCHEMA_VERSION,
  type DocType,
  type DocumentPhotoRow,
  type DocumentRow,
  type DocumentStatus,
  type DocumentWithPhotos,
  type DuplicateMatch,
  type ExtractedFieldRow,
  type JobType,
  type PendingSuggestion,
  type PhotoRole,
  type ProcessingJobRow,
  type SourceOrigin,
} from '../domain/types.ts';
import type { MediaVault, StagedPhotoBlobs } from '../storage/mediaVault.ts';
import type { SqlDatabase } from './sqlAdapter.ts';

export interface IngestPhotoInput {
  plaintextBytes: Uint8Array;
  thumbnailBytes: Uint8Array;
  mimeType: string;
  widthPx: number;
  heightPx: number;
  byteSize: number;
  sha256: string;
  perceptualHash?: string | null;
  role: PhotoRole;
  sourceOrigin: SourceOrigin;
  sourceExternalUri?: string | null;
  capturedAtMs?: number | null;
}

export interface CreateDocumentResult {
  documentId: number;
  documentUuid: string;
  photoIds: number[];
  jobId: number;
  duplicates: DuplicateMatch[];
}

export interface UserEditInput {
  title?: string;
  docType?: DocType | null;
  issuer?: string | null;
  docDate?: string | null;
  amountMinorUnits?: number | null;
  currency?: string | null;
  userNotes?: string;
  metadataPatch?: Record<string, unknown>;
}

const BACKOFF_BASE_MS = 15_000; // 15s, 30s, 60s, 120s, 240s
const BACKOFF_CAP_MS = 30 * 60 * 1000; // 30m

export class VaultRepository {
  private readonly db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.db = db;
  }

  /**
   * Checks exact SHA-256 and optional 64-bit dHash near-duplicates across the Vault.
   */
  async findDuplicates(params: {
    sha256: string;
    perceptualHash?: string | null;
    hammingThreshold?: number;
  }): Promise<DuplicateMatch[]> {
    const threshold =
      params.hammingThreshold ?? DEFAULT_NEAR_DUPLICATE_HAMMING_THRESHOLD;
    const matches: DuplicateMatch[] = [];
    const seenPhotos = new Set<string>();

    // Exact SHA-256 match
    const exactRows = await this.db.getAll<{
      document_id: number;
      doc_uuid: string;
      title: string;
      photo_uuid: string;
    }>(
      `SELECT p.document_id, d.uuid AS doc_uuid, d.title, p.uuid AS photo_uuid
       FROM document_photos p
       JOIN documents d ON d.id = p.document_id
       WHERE p.sha256 = ?`,
      [params.sha256]
    );
    for (const row of exactRows) {
      seenPhotos.add(row.photo_uuid);
      matches.push({
        matchType: 'exact',
        documentId: row.document_id,
        documentUuid: row.doc_uuid,
        title: row.title,
        photoUuid: row.photo_uuid,
        hammingDistance: 0,
      });
    }

    // Near-duplicate dHash check
    if (params.perceptualHash && /^[0-9a-f]{16}$/i.test(params.perceptualHash)) {
      const hashRows = await this.db.getAll<{
        document_id: number;
        doc_uuid: string;
        title: string;
        photo_uuid: string;
        perceptual_hash: string;
      }>(
        `SELECT p.document_id, d.uuid AS doc_uuid, d.title, p.uuid AS photo_uuid, p.perceptual_hash
         FROM document_photos p
         JOIN documents d ON d.id = p.document_id
         WHERE p.perceptual_hash IS NOT NULL`
      );
      for (const row of hashRows) {
        if (seenPhotos.has(row.photo_uuid)) continue;
        if (!/^[0-9a-f]{16}$/i.test(row.perceptual_hash)) continue;
        const dist = hammingDistanceHex64(params.perceptualHash, row.perceptual_hash);
        if (dist <= threshold) {
          matches.push({
            matchType: 'near',
            documentId: row.document_id,
            documentUuid: row.doc_uuid,
            title: row.title,
            photoUuid: row.photo_uuid,
            hammingDistance: dist,
          });
        }
      }
    }

    return matches;
  }

  /**
   * Stage 1 — Instant offline two-phase ingest (ADR-0001, ADR-0003):
   * 1. Encrypt & rename all Photos + thumbnails to relative Vault keys.
   * 2. Commit `documents(status='pending')`, `document_photos`, and `processing_jobs`
   *    in a single BEGIN IMMEDIATE transaction.
   * 3. On DB failure, unlink newly staged files best-effort.
   */
  async ingestNewDocument(params: {
    mediaVault: MediaVault;
    photos: IngestPhotoInput[];
    initialTitle?: string;
    initialDocType?: DocType | null;
    initialJobType?: JobType;
    nowMs?: number;
  }): Promise<CreateDocumentResult> {
    if (params.photos.length === 0) {
      throw new Error('Cannot create a Document without at least one Photo.');
    }
    const nowMs = params.nowMs ?? Date.now();
    const docUuid = generateUuidV4();
    const jobType = params.initialJobType ?? 'extract_meta';

    // Duplicate check prior to persisting
    const duplicates: DuplicateMatch[] = [];
    for (const p of params.photos) {
      const found = await this.findDuplicates({
        sha256: p.sha256,
        perceptualHash: p.perceptualHash,
      });
      duplicates.push(...found);
    }

    // Phase 1: encrypt & stage blobs
    const staged: StagedPhotoBlobs[] = [];
    try {
      for (const p of params.photos) {
        const blob = await params.mediaVault.stageAndEncryptPhoto({
          docUuid,
          plaintextBytes: p.plaintextBytes,
          thumbnailBytes: p.thumbnailBytes,
        });
        staged.push(blob);
      }
    } catch (err) {
      await params.mediaVault.rollbackStaged(staged);
      throw err;
    }

    // Phase 2: atomic DB commit
    try {
      const committed = await this.db.withTransaction(async (tx) => {
        const title =
          params.initialTitle?.trim() ||
          `Document ${new Date(nowMs).toISOString().slice(0, 10)}`;

        const docInsert = await tx.run(
          `INSERT INTO documents (
            uuid, status, title, doc_type, schema_version, created_at_ms, updated_at_ms
          ) VALUES (?, 'pending', ?, ?, ?, ?, ?)`,
          [
            docUuid,
            title,
            params.initialDocType ?? null,
            CURRENT_SCHEMA_VERSION,
            nowMs,
            nowMs,
          ]
        );
        const documentId = docInsert.lastInsertRowId;

        const photoIds: number[] = [];
        for (let i = 0; i < params.photos.length; i++) {
          const p = params.photos[i];
          const s = staged[i];
          const photoInsert = await tx.run(
            `INSERT INTO document_photos (
              uuid, document_id, page_order, role, vault_key, thumb_key,
              mime_type, width_px, height_px, byte_size, sha256, perceptual_hash,
              enc_key_version, enc_nonce, source_origin, source_external_uri,
              captured_at_ms, ingested_at_ms, missing_media
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
            [
              s.photoUuid,
              documentId,
              i,
              p.role,
              s.vaultKey,
              s.thumbKey,
              p.mimeType,
              p.widthPx,
              p.heightPx,
              p.byteSize,
              p.sha256,
              p.perceptualHash ?? null,
              s.encKeyVersion,
              s.encNonce,
              p.sourceOrigin,
              p.sourceExternalUri ?? null,
              p.capturedAtMs ?? null,
              nowMs,
            ]
          );
          photoIds.push(photoInsert.lastInsertRowId);
        }

        const idempotencyKey = `${jobType}:${docUuid}:${CURRENT_PROMPT_VERSION}`;
        const jobInsert = await tx.run(
          `INSERT INTO processing_jobs (
            document_id, job_type, state, attempts, max_attempts,
            next_run_at_ms, idempotency_key, created_at_ms, updated_at_ms
          ) VALUES (?, ?, 'queued', 0, 5, ?, ?, ?, ?)`,
          [documentId, jobType, nowMs, idempotencyKey, nowMs, nowMs]
        );

        return { documentId, photoIds, jobId: jobInsert.lastInsertRowId };
      });

      return {
        documentId: committed.documentId,
        documentUuid: docUuid,
        photoIds: committed.photoIds,
        jobId: committed.jobId,
        duplicates,
      };
    } catch (err) {
      await params.mediaVault.rollbackStaged(staged);
      throw err;
    }
  }

  /**
   * Adds additional Photos (e.g., back side of an ID card) to an existing Document
   * and schedules re-extraction.
   */
  async addPhotosToDocument(params: {
    mediaVault: MediaVault;
    documentId: number;
    photos: IngestPhotoInput[];
    nowMs?: number;
  }): Promise<number[]> {
    const nowMs = params.nowMs ?? Date.now();
    const doc = await this.db.getFirst<{ uuid: string }>(
      'SELECT uuid FROM documents WHERE id = ?',
      [params.documentId]
    );
    if (!doc) throw new Error(`Document ${params.documentId} not found.`);

    const maxOrderRow = await this.db.getFirst<{ m: number | null }>(
      'SELECT MAX(page_order) AS m FROM document_photos WHERE document_id = ?',
      [params.documentId]
    );
    const startOrder = (maxOrderRow?.m ?? -1) + 1;

    const staged: StagedPhotoBlobs[] = [];
    try {
      for (const p of params.photos) {
        staged.push(
          await params.mediaVault.stageAndEncryptPhoto({
            docUuid: doc.uuid,
            plaintextBytes: p.plaintextBytes,
            thumbnailBytes: p.thumbnailBytes,
          })
        );
      }
    } catch (err) {
      await params.mediaVault.rollbackStaged(staged);
      throw err;
    }

    try {
      return await this.db.withTransaction(async (tx) => {
        const ids: number[] = [];
        for (let i = 0; i < params.photos.length; i++) {
          const p = params.photos[i];
          const s = staged[i];
          const res = await tx.run(
            `INSERT INTO document_photos (
              uuid, document_id, page_order, role, vault_key, thumb_key,
              mime_type, width_px, height_px, byte_size, sha256, perceptual_hash,
              enc_key_version, enc_nonce, source_origin, source_external_uri,
              captured_at_ms, ingested_at_ms, missing_media
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
            [
              s.photoUuid,
              params.documentId,
              startOrder + i,
              p.role,
              s.vaultKey,
              s.thumbKey,
              p.mimeType,
              p.widthPx,
              p.heightPx,
              p.byteSize,
              p.sha256,
              p.perceptualHash ?? null,
              s.encKeyVersion,
              s.encNonce,
              p.sourceOrigin,
              p.sourceExternalUri ?? null,
              p.capturedAtMs ?? null,
              nowMs,
            ]
          );
          ids.push(res.lastInsertRowId);
        }

        await tx.run(
          "UPDATE documents SET status = 'pending', updated_at_ms = ? WHERE id = ?",
          [nowMs, params.documentId]
        );
        await tx.run(
          `INSERT OR IGNORE INTO processing_jobs (
            document_id, job_type, state, attempts, max_attempts,
            next_run_at_ms, idempotency_key, created_at_ms, updated_at_ms
          ) VALUES (?, 'reextract', 'queued', 0, 5, ?, ?, ?, ?)`,
          [
            params.documentId,
            nowMs,
            `reextract:${doc.uuid}:p${startOrder + params.photos.length}:${nowMs}`,
            nowMs,
            nowMs,
          ]
        );
        return ids;
      });
    } catch (err) {
      await params.mediaVault.rollbackStaged(staged);
      throw err;
    }
  }

  /**
   * Two-phase Document deletion (ADR-0001, ADR-0002):
   * 1. Inside BEGIN IMMEDIATE: enqueue `vault_key` + `thumb_key` tombstones,
   *    explicitly delete vector rows (virtual tables do NOT cascade!), and delete
   *    parent `documents` row (cascades photos, extracted_fields, processing_jobs,
   *    and fires FTS5 `ad` trigger).
   * 2. Outside transaction: drain `media_deletions` to unlink ciphertext blobs.
   */
  async deleteDocument(
    documentId: number,
    mediaVault: MediaVault,
    nowMs: number = Date.now()
  ): Promise<void> {
    await this.db.withTransaction(async (tx) => {
      await tx.run(
        `INSERT OR IGNORE INTO media_deletions (vault_key, queued_at_ms)
         SELECT vault_key, ? FROM document_photos WHERE document_id = ?`,
        [nowMs, documentId]
      );
      await tx.run(
        `INSERT OR IGNORE INTO media_deletions (vault_key, queued_at_ms)
         SELECT thumb_key, ? FROM document_photos WHERE document_id = ?`,
        [nowMs, documentId]
      );

      // Virtual tables do NOT honor ON DELETE CASCADE
      if (tx.hasVec0) {
        await tx.run('DELETE FROM documents_vec WHERE document_id = ?', [documentId]);
      }
      await tx.run('DELETE FROM documents_vec_fallback WHERE document_id = ?', [
        documentId,
      ]);

      await tx.run('DELETE FROM documents WHERE id = ?', [documentId]);
    });

    await mediaVault.drainTombstones(this.db);
  }

  async getDocumentWithPhotos(documentId: number): Promise<DocumentWithPhotos | null> {
    const doc = await this.db.getFirst<DocumentRow>(
      'SELECT * FROM documents WHERE id = ?',
      [documentId]
    );
    if (!doc) return null;

    const photos = await this.db.getAll<DocumentPhotoRow>(
      'SELECT * FROM document_photos WHERE document_id = ? ORDER BY page_order ASC',
      [documentId]
    );
    const fields = await this.db.getAll<ExtractedFieldRow>(
      'SELECT * FROM extracted_fields WHERE document_id = ? ORDER BY field_key ASC',
      [documentId]
    );

    return { ...doc, photos, fields };
  }

  async listRecentDocuments(options?: {
    status?: DocumentStatus | null;
    docType?: DocType | null;
    limit?: number;
  }): Promise<Array<{ document: DocumentRow; firstPhoto: DocumentPhotoRow | null }>> {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options?.status) {
      clauses.push('status = ?');
      params.push(options.status);
    }
    if (options?.docType) {
      clauses.push('doc_type = ?');
      params.push(options.docType);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 500);
    params.push(limit);

    const docs = await this.db.getAll<DocumentRow>(
      `SELECT * FROM documents ${where} ORDER BY updated_at_ms DESC LIMIT ?`,
      params
    );

    const results: Array<{ document: DocumentRow; firstPhoto: DocumentPhotoRow | null }> = [];
    for (const d of docs) {
      const firstPhoto = await this.db.getFirst<DocumentPhotoRow>(
        'SELECT * FROM document_photos WHERE document_id = ? ORDER BY page_order ASC LIMIT 1',
        [d.id]
      );
      results.push({ document: d, firstPhoto });
    }
    return results;
  }

  /**
   * Immediately stores on-device OCR text so FTS5 keyword search works offline
   * before cloud metadata extraction runs.
   */
  async saveOcrText(
    documentId: number,
    rawOcrText: string,
    nowMs: number = Date.now()
  ): Promise<void> {
    await this.db.withTransaction(async (tx) => {
      await tx.run(
        'UPDATE documents SET raw_ocr_text = ?, updated_at_ms = ? WHERE id = ?',
        [rawOcrText, nowMs, documentId]
      );
      await tx.run(
        `INSERT INTO extracted_fields (
          document_id, field_key, value_text, source, user_overridden, updated_at_ms
        ) VALUES (?, 'raw_ocr_text', ?, 'ocr', 0, ?)
        ON CONFLICT(document_id, field_key) DO UPDATE SET
          value_text = excluded.value_text,
          source = 'ocr',
          updated_at_ms = excluded.updated_at_ms
        WHERE extracted_fields.user_overridden = 0`,
        [documentId, rawOcrText, nowMs]
      );
    });
  }

  /**
   * Writes AI extraction output while strictly protecting `user_overridden = 1` fields (ADR-0005).
   * Returns any conflicting suggestions so the UI can surface non-destructive diff prompts.
   */
  async applyExtractionResult(params: {
    documentId: number;
    payload: ExtractedDocumentPayload;
    modelId: string;
    promptVersion: string;
    skipEmbedQueue?: boolean;
    nowMs?: number;
  }): Promise<{ status: DocumentStatus; suggestions: PendingSuggestion[] }> {
    const nowMs = params.nowMs ?? Date.now();
    const assessment = assessReviewStatus(params.payload, { nowMs });

    const suggestions = await this.db.withTransaction(async (tx) => {
      const existing = await tx.getFirst<DocumentRow>(
        'SELECT * FROM documents WHERE id = ?',
        [params.documentId]
      );
      if (!existing) throw new Error(`Document ${params.documentId} not found`);

      const existingFields = await tx.getAll<ExtractedFieldRow>(
        'SELECT * FROM extracted_fields WHERE document_id = ?',
        [params.documentId]
      );
      const overriddenMap = new Map<string, ExtractedFieldRow>();
      for (const f of existingFields) {
        if (f.user_overridden === 1) overriddenMap.set(f.field_key, f);
      }

      const pendingSuggestions: PendingSuggestion[] = [];
      const pick = <T extends string | number | null>(
        fieldKey: string,
        aiValue: T,
        currentValue: T
      ): T => {
        const overridden = overriddenMap.get(fieldKey);
        if (overridden) {
          const aiStr = aiValue === null ? null : String(aiValue);
          const curStr = currentValue === null ? null : String(currentValue);
          if (aiStr !== null && aiStr !== curStr) {
            pendingSuggestions.push({
              fieldKey,
              currentValue: curStr,
              suggestedValue: aiStr,
              modelId: params.modelId,
              detectedAtMs: nowMs,
            });
          }
          return currentValue;
        }
        return aiValue;
      };

      const nextTitle = pick(
        'title',
        params.payload.title ?? existing.title,
        existing.title
      );
      const nextDocType = pick(
        'doc_type',
        params.payload.doc_type,
        existing.doc_type
      );
      const nextIssuer = pick('issuer', params.payload.issuer, existing.issuer);
      const nextDate = pick('doc_date', params.payload.doc_date, existing.doc_date);
      const nextAmount = pick(
        'amount_minor_units',
        params.payload.amount_minor_units,
        existing.amount_minor_units
      );
      const nextCurrency = pick(
        'currency',
        params.payload.currency,
        existing.currency
      );

      // Keep longer OCR text if the new run produced less (e.g., partial fallback)
      const nextOcr =
        params.payload.raw_ocr_text.trim().length >= existing.raw_ocr_text.trim().length
          ? params.payload.raw_ocr_text
          : existing.raw_ocr_text;

      // Preserve any existing user metadata keys while merging AI metadata
      let prevMeta: Record<string, unknown> = {};
      try {
        prevMeta = JSON.parse(existing.metadata_json || '{}');
      } catch {
        prevMeta = {};
      }
      const nextMeta: Record<string, unknown> = {
        ...prevMeta,
        ...params.payload.metadata,
        review_reasons: assessment.reasons,
      };
      if (pendingSuggestions.length > 0) {
        nextMeta.pending_suggestions = pendingSuggestions;
      } else {
        delete nextMeta.pending_suggestions;
      }

      const nextStatus: DocumentStatus =
        existing.status === 'missing_media'
          ? 'missing_media'
          : existing.user_verified_at_ms !== null
            ? 'ready'
            : assessment.status;

      await tx.run(
        `UPDATE documents SET
          status = ?, title = ?, doc_type = ?, issuer = ?, doc_date = ?,
          amount_minor_units = ?, currency = ?, raw_ocr_text = ?, metadata_json = ?,
          schema_version = ?, extraction_model_id = ?, prompt_version = ?,
          updated_at_ms = ?
         WHERE id = ?`,
        [
          nextStatus,
          nextTitle,
          nextDocType,
          nextIssuer,
          nextDate,
          nextAmount,
          nextCurrency,
          nextOcr,
          JSON.stringify(nextMeta),
          CURRENT_SCHEMA_VERSION,
          params.modelId,
          params.promptVersion,
          nowMs,
          params.documentId,
        ]
      );

      // Upsert per-field provenance rows (NEVER clobber user_overridden = 1)
      const fieldEntries: Array<[string, string | null, number | null]> = [
        ['title', params.payload.title, null],
        ['doc_type', params.payload.doc_type, null],
        ['issuer', params.payload.issuer, null],
        ['doc_date', params.payload.doc_date, null],
        [
          'amount_minor_units',
          params.payload.amount_minor_units !== null
            ? String(params.payload.amount_minor_units)
            : null,
          params.payload.amount_minor_units,
        ],
        ['currency', params.payload.currency, null],
        ['invoice_number', params.payload.metadata.invoice_number, null],
        ['due_date', params.payload.metadata.due_date, null],
        ['expiry_date', params.payload.metadata.expiry_date, null],
        ['id_number_last4', params.payload.metadata.id_number_last4, null],
        ['patient_or_holder', params.payload.metadata.patient_or_holder, null],
        ['doctor_name', params.payload.metadata.doctor_name, null],
        ['policy_or_warranty_ref', params.payload.metadata.policy_or_warranty_ref, null],
        ['serial_number', params.payload.metadata.serial_number, null],
      ];

      for (const [key, valText, valInt] of fieldEntries) {
        if (overriddenMap.has(key)) continue;
        await tx.run(
          `INSERT INTO extracted_fields (
            document_id, field_key, value_text, value_int,
            source, user_overridden, model_id, updated_at_ms
          ) VALUES (?, ?, ?, ?, 'ai', 0, ?, ?)
          ON CONFLICT(document_id, field_key) DO UPDATE SET
            value_text = excluded.value_text,
            value_int = excluded.value_int,
            source = 'ai',
            model_id = excluded.model_id,
            updated_at_ms = excluded.updated_at_ms
          WHERE extracted_fields.user_overridden = 0`,
          [params.documentId, key, valText, valInt, params.modelId, nowMs]
        );
      }

      // Queue async embedding job unless server already returned the embedding vector
      if (!params.skipEmbedQueue) {
        await tx.run(
          `INSERT OR IGNORE INTO processing_jobs (
            document_id, job_type, state, attempts, max_attempts,
            next_run_at_ms, idempotency_key, created_at_ms, updated_at_ms
          ) VALUES (?, 'embed', 'queued', 0, 5, ?, ?, ?, ?)`,
          [
            params.documentId,
            nowMs,
            `embed:${existing.uuid}:${nowMs}`,
            nowMs,
            nowMs,
          ]
        );
      }

      return pendingSuggestions;
    });

    const updated = await this.db.getFirst<{ status: DocumentStatus }>(
      'SELECT status FROM documents WHERE id = ?',
      [params.documentId]
    );
    return { status: updated?.status ?? assessment.status, suggestions };
  }

  /**
   * Stage 3 — Human review & edit: marks modified fields `source='user'`, `user_overridden=1`,
   * sets `user_verified_at_ms`, and queues an async `'embed'` refresh.
   */
  async applyUserEdits(
    documentId: number,
    edits: UserEditInput,
    nowMs: number = Date.now()
  ): Promise<void> {
    await this.db.withTransaction(async (tx) => {
      const existing = await tx.getFirst<DocumentRow>(
        'SELECT * FROM documents WHERE id = ?',
        [documentId]
      );
      if (!existing) throw new Error(`Document ${documentId} not found.`);

      const setClauses: string[] = [
        'user_verified_at_ms = ?',
        "status = CASE WHEN status = 'missing_media' THEN 'missing_media' ELSE 'ready' END",
        'updated_at_ms = ?',
      ];
      const values: (string | number | null)[] = [nowMs, nowMs];

      const upsertOverride = async (
        key: string,
        valText: string | null,
        valInt: number | null = null
      ) => {
        await tx.run(
          `INSERT INTO extracted_fields (
            document_id, field_key, value_text, value_int,
            source, user_overridden, model_id, updated_at_ms
          ) VALUES (?, ?, ?, ?, 'user', 1, 'user', ?)
          ON CONFLICT(document_id, field_key) DO UPDATE SET
            value_text = excluded.value_text,
            value_int = excluded.value_int,
            source = 'user',
            user_overridden = 1,
            model_id = 'user',
            updated_at_ms = excluded.updated_at_ms`,
          [documentId, key, valText, valInt, nowMs]
        );
      };

      if (edits.title !== undefined) {
        setClauses.push('title = ?');
        values.push(edits.title.trim());
        await upsertOverride('title', edits.title.trim());
      }
      if (edits.docType !== undefined) {
        setClauses.push('doc_type = ?');
        values.push(edits.docType);
        await upsertOverride('doc_type', edits.docType);
      }
      if (edits.issuer !== undefined) {
        const v = edits.issuer?.trim() || null;
        setClauses.push('issuer = ?');
        values.push(v);
        await upsertOverride('issuer', v);
      }
      if (edits.docDate !== undefined) {
        const v = edits.docDate?.trim() || null;
        setClauses.push('doc_date = ?');
        values.push(v);
        await upsertOverride('doc_date', v);
      }
      if (edits.amountMinorUnits !== undefined) {
        setClauses.push('amount_minor_units = ?');
        values.push(edits.amountMinorUnits);
        await upsertOverride(
          'amount_minor_units',
          edits.amountMinorUnits !== null ? String(edits.amountMinorUnits) : null,
          edits.amountMinorUnits
        );
      }
      if (edits.currency !== undefined) {
        const v = edits.currency?.trim().toUpperCase() || null;
        setClauses.push('currency = ?');
        values.push(v);
        await upsertOverride('currency', v);
      }
      if (edits.userNotes !== undefined) {
        setClauses.push('user_notes = ?');
        values.push(edits.userNotes);
      }
      if (edits.metadataPatch) {
        let prevMeta: Record<string, unknown> = {};
        try {
          prevMeta = JSON.parse(existing.metadata_json || '{}');
        } catch {
          prevMeta = {};
        }
        const merged = { ...prevMeta, ...edits.metadataPatch };
        delete merged.review_reasons;
        delete merged.pending_suggestions;
        setClauses.push('metadata_json = ?');
        values.push(JSON.stringify(merged));
      }

      values.push(documentId);
      await tx.run(
        `UPDATE documents SET ${setClauses.join(', ')} WHERE id = ?`,
        values
      );

      await tx.run(
        `INSERT OR IGNORE INTO processing_jobs (
          document_id, job_type, state, attempts, max_attempts,
          next_run_at_ms, idempotency_key, created_at_ms, updated_at_ms
        ) VALUES (?, 'embed', 'queued', 0, 5, ?, ?, ?, ?)`,
        [documentId, nowMs, `embed:${existing.uuid}:edit:${nowMs}`, nowMs, nowMs]
      );
    });
  }

  /**
   * Stores a document embedding vector into sqlite-vec `vec0` (if available)
   * AND the portable fallback table.
   */
  async saveEmbedding(params: {
    documentId: number;
    embedding: Float32Array;
    modelId: string;
    nowMs?: number;
  }): Promise<void> {
    const nowMs = params.nowMs ?? Date.now();
    const blob = float32ToBytes(params.embedding);

    await this.db.withTransaction(async (tx) => {
      if (tx.hasVec0) {
        await tx.run('DELETE FROM documents_vec WHERE document_id = ?', [
          params.documentId,
        ]);
        await tx.run(
          'INSERT INTO documents_vec (document_id, embedding) VALUES (?, ?)',
          [params.documentId, blob]
        );
      }
      await tx.run(
        `INSERT INTO documents_vec_fallback (document_id, embedding, dim, model_id, updated_at_ms)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(document_id) DO UPDATE SET
           embedding = excluded.embedding,
           dim = excluded.dim,
           model_id = excluded.model_id,
           updated_at_ms = excluded.updated_at_ms`,
        [params.documentId, blob, params.embedding.length, params.modelId, nowMs]
      );
      await tx.run(
        'UPDATE documents SET embedding_model_id = ?, updated_at_ms = ? WHERE id = ?',
        [params.modelId, nowMs, params.documentId]
      );
    });
  }

  /** Atomically claims the next due job so overlapping foreground/background drains don't collide. */
  async claimNextDueJob(nowMs: number = Date.now()): Promise<ProcessingJobRow | null> {
    return this.db.withTransaction(async (tx) => {
      const candidate = await tx.getFirst<ProcessingJobRow>(
        `SELECT * FROM processing_jobs
         WHERE state IN ('queued', 'failed_retryable')
           AND next_run_at_ms <= ?
         ORDER BY next_run_at_ms ASC, id ASC
         LIMIT 1`,
        [nowMs]
      );
      if (!candidate) return null;

      await tx.run(
        `UPDATE processing_jobs
         SET state = 'running', attempts = attempts + 1, updated_at_ms = ?
         WHERE id = ?`,
        [nowMs, candidate.id]
      );

      if (candidate.job_type === 'extract_meta' || candidate.job_type === 'reextract') {
        await tx.run(
          "UPDATE documents SET status = 'processing', updated_at_ms = ? WHERE id = ? AND status NOT IN ('missing_media','ready')",
          [nowMs, candidate.document_id]
        );
      }

      return { ...candidate, state: 'running', attempts: candidate.attempts + 1 };
    });
  }

  async markJobSucceeded(jobId: number, nowMs: number = Date.now()): Promise<void> {
    await this.db.run(
      "UPDATE processing_jobs SET state = 'succeeded', last_error = NULL, updated_at_ms = ? WHERE id = ?",
      [nowMs, jobId]
    );
  }

  async markJobFailed(params: {
    job: ProcessingJobRow;
    error: string;
    retryable: boolean;
    nowMs?: number;
  }): Promise<void> {
    const nowMs = params.nowMs ?? Date.now();
    const canRetry = params.retryable && params.job.attempts < params.job.max_attempts;
    const delay = Math.min(
      BACKOFF_BASE_MS * 2 ** Math.max(0, params.job.attempts - 1),
      BACKOFF_CAP_MS
    );

    await this.db.withTransaction(async (tx) => {
      await tx.run(
        `UPDATE processing_jobs
         SET state = ?, next_run_at_ms = ?, last_error = ?, updated_at_ms = ?
         WHERE id = ?`,
        [
          canRetry ? 'failed_retryable' : 'failed_permanent',
          canRetry ? nowMs + delay : params.job.next_run_at_ms,
          params.error.slice(0, 500),
          nowMs,
          params.job.id,
        ]
      );

      if (
        !canRetry &&
        (params.job.job_type === 'extract_meta' || params.job.job_type === 'reextract')
      ) {
        await tx.run(
          "UPDATE documents SET status = 'failed', updated_at_ms = ? WHERE id = ? AND status NOT IN ('missing_media','ready')",
          [nowMs, params.job.document_id]
        );
      }
    });
  }

  async enqueueReextractForDocument(
    documentId: number,
    nowMs: number = Date.now()
  ): Promise<void> {
    const doc = await this.db.getFirst<{ uuid: string }>(
      'SELECT uuid FROM documents WHERE id = ?',
      [documentId]
    );
    if (!doc) throw new Error(`Document ${documentId} not found.`);
    await this.db.run(
      `INSERT INTO processing_jobs (
        document_id, job_type, state, attempts, max_attempts,
        next_run_at_ms, idempotency_key, created_at_ms, updated_at_ms
      ) VALUES (?, 'reextract', 'queued', 0, 5, ?, ?, ?, ?)`,
      [documentId, nowMs, `reextract:${doc.uuid}:manual:${nowMs}`, nowMs, nowMs]
    );
  }

  /** Resets backoff on any pending/failed jobs for a document so Retry runs immediately. */
  async resetJobsForImmediateRun(
    documentId: number,
    nowMs: number = Date.now()
  ): Promise<void> {
    await this.db.run(
      `UPDATE processing_jobs
       SET state = 'queued', next_run_at_ms = ?, attempts = 0, updated_at_ms = ?
       WHERE document_id = ? AND state IN ('failed_retryable','failed_permanent','queued')`,
      [nowMs, nowMs, documentId]
    );
  }

  /**
   * Selective non-destructive re-indexing after a model/prompt/embedding upgrade (ADR-0005).
   */
  async enqueueOutdatedJobs(params: {
    targetPromptVersion?: string;
    targetEmbeddingModelId?: string;
    nowMs?: number;
  }): Promise<{ reextractQueued: number; embedQueued: number }> {
    const nowMs = params.nowMs ?? Date.now();
    let reextractQueued = 0;
    let embedQueued = 0;

    if (params.targetPromptVersion) {
      const docs = await this.db.getAll<{ id: number; uuid: string }>(
        `SELECT id, uuid FROM documents
         WHERE (prompt_version IS NULL OR prompt_version != ?)
           AND status != 'missing_media'`,
        [params.targetPromptVersion]
      );
      for (const d of docs) {
        const res = await this.db.run(
          `INSERT OR IGNORE INTO processing_jobs (
            document_id, job_type, state, attempts, max_attempts,
            next_run_at_ms, idempotency_key, created_at_ms, updated_at_ms
          ) VALUES (?, 'reextract', 'queued', 0, 5, ?, ?, ?, ?)`,
          [d.id, nowMs, `reextract:${d.uuid}:${params.targetPromptVersion}`, nowMs, nowMs]
        );
        reextractQueued += res.changes;
      }
    }

    if (params.targetEmbeddingModelId) {
      const docs = await this.db.getAll<{ id: number; uuid: string }>(
        `SELECT id, uuid FROM documents
         WHERE (embedding_model_id IS NULL OR embedding_model_id != ?)`,
        [params.targetEmbeddingModelId]
      );
      for (const d of docs) {
        const res = await this.db.run(
          `INSERT OR IGNORE INTO processing_jobs (
            document_id, job_type, state, attempts, max_attempts,
            next_run_at_ms, idempotency_key, created_at_ms, updated_at_ms
          ) VALUES (?, 'embed', 'queued', 0, 5, ?, ?, ?, ?)`,
          [d.id, nowMs, `embed:${d.uuid}:${params.targetEmbeddingModelId}`, nowMs, nowMs]
        );
        embedQueued += res.changes;
      }
    }

    return { reextractQueued, embedQueued };
  }

  async getQueueStats(): Promise<Record<string, number>> {
    const rows = await this.db.getAll<{ state: string; c: number }>(
      'SELECT state, count(*) AS c FROM processing_jobs GROUP BY state'
    );
    const out: Record<string, number> = {
      queued: 0,
      running: 0,
      succeeded: 0,
      failed_retryable: 0,
      failed_permanent: 0,
    };
    for (const r of rows) out[r.state] = r.c;
    return out;
  }

  async getVaultCounts(): Promise<{
    documents: number;
    photos: number;
    needsReview: number;
    pending: number;
    missingMedia: number;
    pendingTombstones: number;
  }> {
    const [d, p, nr, pend, mm, tomb] = await Promise.all([
      this.db.getFirst<{ c: number }>('SELECT count(*) AS c FROM documents'),
      this.db.getFirst<{ c: number }>('SELECT count(*) AS c FROM document_photos'),
      this.db.getFirst<{ c: number }>(
        "SELECT count(*) AS c FROM documents WHERE status = 'needs_review'"
      ),
      this.db.getFirst<{ c: number }>(
        "SELECT count(*) AS c FROM documents WHERE status IN ('pending','processing')"
      ),
      this.db.getFirst<{ c: number }>(
        "SELECT count(*) AS c FROM documents WHERE status = 'missing_media'"
      ),
      this.db.getFirst<{ c: number }>('SELECT count(*) AS c FROM media_deletions'),
    ]);
    return {
      documents: d?.c ?? 0,
      photos: p?.c ?? 0,
      needsReview: nr?.c ?? 0,
      pending: pend?.c ?? 0,
      missingMedia: mm?.c ?? 0,
      pendingTombstones: tomb?.c ?? 0,
    };
  }

  async getMeta(key: string): Promise<string | null> {
    const row = await this.db.getFirst<{ value: string }>(
      'SELECT value FROM vault_meta WHERE key = ?',
      [key]
    );
    return row?.value ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.db.run(
      `INSERT INTO vault_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, value]
    );
  }
}
