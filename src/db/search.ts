import { bytesToFloat32, float32ToBytes } from '../crypto/bytes.ts';
import type { DocumentRow, SearchFilter, SearchHit } from '../domain/types.ts';
import type { SqlBindValue, SqlDatabase } from './sqlAdapter.ts';
import { FTS_INTEGRITY_CHECK_SQL, FTS_REBUILD_SQL } from './ddl.ts';

/**
 * Hybrid search engine combining:
 * 1. Structured SQL filters (doc_type, date range, issuer, integer minor-unit amount range, status)
 * 2. FTS5 BM25 keyword search (unicode61 remove_diacritics 2 — handles Latin + Devanagari/Hindi)
 * 3. Vector cosine k-NN (sqlite-vec `vec0` when available; portable fallback otherwise)
 * 4. Reciprocal Rank Fusion (RRF): 1/(60 + r_fts) + 1/(60 + r_vec)
 */

const RRF_K = 60;
const CANDIDATE_LIMIT = 50;

/**
 * Builds a safe FTS5 MATCH query from free-form user input.
 * Quotes each token and appends `*` for fast prefix matching across Latin & Devanagari scripts.
 */
export function buildSafeFtsQuery(rawInput: string): string {
  const cleaned = rawInput
    .trim()
    // Keep Unicode letters, combining marks (essential for Devanagari matras!), digits, and whitespace
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';

  const tokens = cleaned
    .split(' ')
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter((t) => t.length > 0)
    .slice(0, 12);

  if (tokens.length === 0) return '';

  return tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' ');
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export class HybridSearchEngine {
  private readonly db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.db = db;
  }

  async search(params: {
    filter: SearchFilter;
    queryVector?: Float32Array | null;
  }): Promise<SearchHit[]> {
    const { filter, queryVector } = params;
    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100);
    const ftsQuery = buildSafeFtsQuery(filter.query ?? '');

    // Build structured SQL filter clause
    const whereClauses: string[] = [];
    const whereParams: SqlBindValue[] = [];
    if (filter.docType) {
      whereClauses.push('d.doc_type = ?');
      whereParams.push(filter.docType);
    }
    if (filter.dateFrom) {
      whereClauses.push('d.doc_date >= ?');
      whereParams.push(filter.dateFrom);
    }
    if (filter.dateTo) {
      whereClauses.push('d.doc_date <= ?');
      whereParams.push(filter.dateTo);
    }
    if (filter.issuer && filter.issuer.trim()) {
      whereClauses.push('LOWER(d.issuer) LIKE ?');
      whereParams.push(`%${filter.issuer.trim().toLowerCase()}%`);
    }
    if (filter.minAmountMinor != null) {
      whereClauses.push('d.amount_minor_units >= ?');
      whereParams.push(filter.minAmountMinor);
    }
    if (filter.maxAmountMinor != null) {
      whereClauses.push('d.amount_minor_units <= ?');
      whereParams.push(filter.maxAmountMinor);
    }
    if (filter.status) {
      whereClauses.push('d.status = ?');
      whereParams.push(filter.status);
    }
    const whereSql = whereClauses.length > 0 ? whereClauses.join(' AND ') : '1=1';

    // Pure browse/filter mode when no text query is provided
    if (!ftsQuery && !queryVector) {
      const rows = await this.db.getAll<DocumentRow>(
        `SELECT d.* FROM documents d
         WHERE ${whereSql}
         ORDER BY COALESCE(d.doc_date, '') DESC, d.updated_at_ms DESC
         LIMIT ?`,
        [...whereParams, limit]
      );
      return this.hydrateHits(
        rows.map((d) => ({
          doc: d,
          snippet: null,
          rrfScore: 0,
          ftsRank: null,
          vecRank: null,
          matchSource: 'filter' as const,
        }))
      );
    }

    // 1. FTS5 BM25 hits
    const ftsRanks = new Map<number, { rank: number; snippet: string | null }>();
    if (ftsQuery) {
      const ftsRows = await this.db.getAll<{ id: number; snippet: string | null }>(
        `SELECT f.rowid AS id,
                snippet(documents_fts, 3, '[', ']', '…', 18) AS snippet
         FROM documents_fts f
         JOIN documents d ON d.id = f.rowid
         WHERE ${whereSql} AND documents_fts MATCH ?
         ORDER BY bm25(documents_fts, 5.0, 2.0, 3.0, 1.0, 2.0, 1.0)
         LIMIT ?`,
        [...whereParams, ftsQuery, CANDIDATE_LIMIT]
      );
      ftsRows.forEach((row, idx) => {
        ftsRanks.set(row.id, { rank: idx + 1, snippet: row.snippet });
      });
    }

    // 2. Semantic vector k-NN hits (native vec0 or portable cosine fallback)
    const vecRanks = new Map<number, number>();
    if (queryVector && queryVector.length > 0) {
      if (this.db.hasVec0) {
        const queryBlob = float32ToBytes(queryVector);
        const vecRows = await this.db.getAll<{ id: number }>(
          `SELECT v.document_id AS id
           FROM documents_vec v
           JOIN documents d ON d.id = v.document_id
           WHERE ${whereSql} AND v.embedding MATCH ? AND k = ?
           ORDER BY v.distance ASC`,
          [...whereParams, queryBlob, CANDIDATE_LIMIT]
        );
        vecRows.forEach((row, idx) => vecRanks.set(row.id, idx + 1));
      } else {
        const candidates = await this.db.getAll<{
          id: number;
          embedding: Uint8Array;
        }>(
          `SELECT d.id, v.embedding
           FROM documents_vec_fallback v
           JOIN documents d ON d.id = v.document_id
           WHERE ${whereSql}`,
          whereParams
        );
        const scored = candidates
          .map((row) => ({
            id: row.id,
            sim: cosineSimilarity(queryVector, bytesToFloat32(row.embedding)),
          }))
          .filter((item) => item.sim > 0.05)
          .sort((a, b) => b.sim - a.sim)
          .slice(0, CANDIDATE_LIMIT);
        scored.forEach((item, idx) => vecRanks.set(item.id, idx + 1));
      }
    }

    // 3. Fuse ranks via Reciprocal Rank Fusion (RRF)
    const allIds = new Set<number>([...ftsRanks.keys(), ...vecRanks.keys()]);
    if (allIds.size === 0) return [];

    const ranked = Array.from(allIds)
      .map((id) => {
        const fts = ftsRanks.get(id) ?? null;
        const vRank = vecRanks.get(id) ?? null;
        const score =
          (fts ? 1 / (RRF_K + fts.rank) : 0) + (vRank ? 1 / (RRF_K + vRank) : 0);
        const matchSource: SearchHit['matchSource'] =
          fts && vRank ? 'hybrid' : fts ? 'keyword' : 'semantic';
        return {
          id,
          snippet: fts?.snippet ?? null,
          rrfScore: score,
          ftsRank: fts?.rank ?? null,
          vecRank: vRank,
          matchSource,
        };
      })
      .sort((a, b) => b.rrfScore - a.rrfScore)
      .slice(0, limit);

    // Fetch document rows in one query
    const placeholders = ranked.map(() => '?').join(',');
    const docs = await this.db.getAll<DocumentRow>(
      `SELECT * FROM documents WHERE id IN (${placeholders})`,
      ranked.map((r) => r.id)
    );
    const docMap = new Map<number, DocumentRow>(docs.map((d) => [d.id, d]));

    const hydrated = ranked
      .map((r) => {
        const doc = docMap.get(r.id);
        if (!doc) return null;
        return {
          doc,
          snippet: r.snippet,
          rrfScore: r.rrfScore,
          ftsRank: r.ftsRank,
          vecRank: r.vecRank,
          matchSource: r.matchSource,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return this.hydrateHits(hydrated);
  }

  private async hydrateHits(
    items: Array<{
      doc: DocumentRow;
      snippet: string | null;
      rrfScore: number;
      ftsRank: number | null;
      vecRank: number | null;
      matchSource: SearchHit['matchSource'];
    }>
  ): Promise<SearchHit[]> {
    const out: SearchHit[] = [];
    for (const item of items) {
      const thumb = await this.db.getFirst<{
        thumb_key: string;
        photo_uuid: string;
      }>(
        `SELECT thumb_key, uuid AS photo_uuid
         FROM document_photos
         WHERE document_id = ?
         ORDER BY page_order ASC LIMIT 1`,
        [item.doc.id]
      );
      out.push({
        document: item.doc,
        thumbKey: thumb?.thumb_key ?? null,
        thumbDocUuid: thumb ? item.doc.uuid : null,
        thumbPhotoUuid: thumb?.photo_uuid ?? null,
        snippet: item.snippet,
        rrfScore: item.rrfScore,
        ftsRank: item.ftsRank,
        vecRank: item.vecRank,
        matchSource: item.matchSource,
      });
    }
    return out;
  }

  async checkFtsIntegrity(): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.db.exec(FTS_INTEGRITY_CHECK_SQL);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  async rebuildFtsIndex(): Promise<void> {
    await this.db.exec(FTS_REBUILD_SQL);
  }
}
