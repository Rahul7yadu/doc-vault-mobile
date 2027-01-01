import { bytesToFloat32 } from '../crypto/bytes.ts';
import {
  DOC_TYPE_LABELS,
  type DocType,
  type DocumentPhotoRow,
  type DocumentRow,
} from '../domain/types.ts';
import { cosineSimilarity } from './search.ts';
import type { SqlDatabase } from './sqlAdapter.ts';

/**
 * Ephemeral centroid-based Document Groups engine (ADR-0006).
 * - Clusters Documents using existing per-Document text/metadata embeddings
 *   (`documents_vec` when sqlite-vec vec0 is loaded, or `documents_vec_fallback`).
 * - Scoped to a single `embedding_model_id` so incompatible vector spaces are never mixed.
 * - Deterministic local auto-labels: dominant issuer -> dominant doc_type -> shared keywords/tags.
 * - Memoized in memory with automatic invalidation on document changes.
 */

export interface GroupedDocumentItem {
  document: DocumentRow;
  firstPhoto: DocumentPhotoRow | null;
}

export type GroupLabelSource = 'issuer' | 'doc_type' | 'keywords' | 'fallback';

export interface DocumentGroup {
  id: string;
  label: string;
  labelSource: GroupLabelSource;
  count: number;
  avgSimilarity: number;
  items: GroupedDocumentItem[];
}

export interface DocumentGroupsResult {
  groups: DocumentGroup[];
  ungrouped: GroupedDocumentItem[];
  pendingEmbeddingCount: number;
  mismatchedModelCount: number;
  activeModelId: string | null;
  threshold: number;
  computedAtMs: number;
}

export interface ClusterEntry {
  item: GroupedDocumentItem;
  vector: Float32Array;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'have', 'your', 'will',
  'not', 'are', 'was', 'were', 'has', 'had', 'been', 'but', 'all', 'any', 'can',
  'may', 'one', 'two', 'new', 'per', 'via', 'due', 'paid', 'total', 'amount',
  'date', 'page', 'document', 'untitled', 'copy', 'scan', 'image', 'photo',
  'pdf', 'doc', 'number', 'num', 'ref', 'ltd', 'pvt', 'inc', 'llc', 'com',
]);

const DOC_TYPE_PLURAL_LABELS: Record<DocType, string> = {
  receipt: 'Receipts',
  bill: 'Bills',
  id_card: 'ID Cards',
  prescription: 'Prescriptions',
  warranty: 'Warranties',
  certificate: 'Certificates',
  letter: 'Letters',
  note: 'Notes',
};

/**
 * Default cosine similarity threshold tuned per embedding family.
 * Feature-hashing vectors (`local-hash-256-v1`) yield lower absolute cosine scores
 * than dense semantic neural embeddings.
 */
export function getDefaultSimilarityThreshold(modelId: string | null): number {
  if (!modelId || modelId.startsWith('local-hash-')) {
    return 0.28;
  }
  return 0.55;
}

function l2Normalize(vec: Float32Array): Float32Array {
  const out = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return out;
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i] / norm;
  }
  return out;
}

function hasNonZeroVector(vec: Float32Array): boolean {
  for (let i = 0; i < vec.length; i++) {
    if (vec[i] !== 0) return true;
  }
  return false;
}

function sortItemsRecency(items: GroupedDocumentItem[]): GroupedDocumentItem[] {
  return [...items].sort((a, b) => {
    const dateA = a.document.doc_date ?? '';
    const dateB = b.document.doc_date ?? '';
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    if (a.document.updated_at_ms !== b.document.updated_at_ms) {
      return b.document.updated_at_ms - a.document.updated_at_ms;
    }
    return b.document.id - a.document.id;
  });
}

function titleCaseWord(word: string): string {
  if (!word) return word;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Deterministic local labeler:
 * 1. Dominant issuer (shared by >= 2 members and >= 50% of the Group)
 * 2. Dominant doc_type (shared by >= 50% of the Group)
 * 3. Top 1-2 shared keywords from title + metadata tags (shared by >= 2 members)
 * 4. Fallback: "Related Documents"
 */
export function labelDocumentGroup(items: GroupedDocumentItem[]): {
  label: string;
  source: GroupLabelSource;
} {
  const n = items.length;
  const majority = Math.max(2, Math.ceil(n * 0.5));

  // 1. Dominant issuer
  const issuerCounts = new Map<string, { display: string; count: number }>();
  for (const { document } of items) {
    const raw = document.issuer?.trim();
    if (!raw) continue;
    const key = raw.toLowerCase();
    const prev = issuerCounts.get(key);
    if (prev) {
      prev.count += 1;
    } else {
      issuerCounts.set(key, { display: raw, count: 1 });
    }
  }
  const bestIssuer = Array.from(issuerCounts.values())
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))[0];
  if (bestIssuer && bestIssuer.count >= majority) {
    return { label: bestIssuer.display, source: 'issuer' };
  }

  // 2. Dominant doc_type
  const typeCounts = new Map<DocType, number>();
  for (const { document } of items) {
    if (!document.doc_type) continue;
    typeCounts.set(document.doc_type, (typeCounts.get(document.doc_type) ?? 0) + 1);
  }
  const bestType = Array.from(typeCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (bestType && bestType[1] >= majority) {
    const plural = DOC_TYPE_PLURAL_LABELS[bestType[0]] ?? DOC_TYPE_LABELS[bestType[0]];
    return { label: plural, source: 'doc_type' };
  }

  // 3. Shared keywords from title + tags
  const keywordDocCounts = new Map<string, number>();
  for (const { document } of items) {
    const seenInDoc = new Set<string>();
    const rawParts: string[] = [];
    if (document.title) rawParts.push(document.title);
    try {
      const meta = JSON.parse(document.metadata_json || '{}') as { tags?: string[] };
      if (Array.isArray(meta.tags)) rawParts.push(meta.tags.join(' '));
    } catch {
      // ignore invalid json
    }
    const normalized = rawParts
      .join(' ')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
      .split(/\s+/);
    for (const token of normalized) {
      if (token.length < 3 || STOPWORDS.has(token) || /^\d+$/.test(token)) continue;
      seenInDoc.add(token);
    }
    for (const token of seenInDoc) {
      keywordDocCounts.set(token, (keywordDocCounts.get(token) ?? 0) + 1);
    }
  }
  const topKeywords = Array.from(keywordDocCounts.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([word]) => titleCaseWord(word));

  if (topKeywords.length > 0) {
    return { label: topKeywords.join(' · '), source: 'keywords' };
  }

  return { label: 'Related Documents', source: 'fallback' };
}

/**
 * Deterministic centroid-based greedy cosine clustering.
 * Each embedded Document joins at most one Group (the closest centroid >= threshold).
 * Groups smaller than `minGroupSize` are returned as `singletons`.
 */
export function clusterDocumentsByCentroid(
  entries: ClusterEntry[],
  options?: {
    threshold?: number;
    minGroupSize?: number;
  }
): {
  groups: DocumentGroup[];
  singletons: GroupedDocumentItem[];
} {
  const threshold = options?.threshold ?? getDefaultSimilarityThreshold(null);
  const minGroupSize = Math.max(2, options?.minGroupSize ?? 2);

  // Deterministic processing order by document.id ascending
  const ordered = [...entries].sort(
    (a, b) => a.item.document.id - b.item.document.id
  );

  interface InternalCluster {
    sum: Float32Array;
    centroid: Float32Array;
    members: Array<{ item: GroupedDocumentItem; normVec: Float32Array }>;
  }

  const clusters: InternalCluster[] = [];
  const singletons: GroupedDocumentItem[] = [];

  for (const entry of ordered) {
    const normVec = l2Normalize(entry.vector);
    if (!hasNonZeroVector(normVec)) {
      singletons.push(entry.item);
      continue;
    }

    let bestIdx = -1;
    let bestSim = -1;
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      if (c.centroid.length !== normVec.length) continue;
      const sim = cosineSimilarity(normVec, c.centroid);
      if (sim >= threshold && sim > bestSim) {
        bestSim = sim;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      const target = clusters[bestIdx];
      for (let j = 0; j < normVec.length; j++) {
        target.sum[j] += normVec[j];
      }
      target.centroid = l2Normalize(target.sum);
      target.members.push({ item: entry.item, normVec });
    } else {
      clusters.push({
        sum: new Float32Array(normVec),
        centroid: new Float32Array(normVec),
        members: [{ item: entry.item, normVec }],
      });
    }
  }

  const groups: DocumentGroup[] = [];
  for (const cluster of clusters) {
    if (cluster.members.length < minGroupSize) {
      for (const m of cluster.members) {
        singletons.push(m.item);
      }
      continue;
    }

    // Average cosine similarity of each member to the final centroid
    let simTotal = 0;
    for (const m of cluster.members) {
      simTotal += cosineSimilarity(m.normVec, cluster.centroid);
    }
    const avgSimilarity = Math.max(0, Math.min(1, simTotal / cluster.members.length));

    const sortedItems = sortItemsRecency(cluster.members.map((m) => m.item));
    const { label, source } = labelDocumentGroup(sortedItems);
    const stableIds = cluster.members
      .map((m) => m.item.document.id)
      .sort((a, b) => a - b)
      .join('-');

    groups.push({
      id: `grp-${stableIds}`,
      label,
      labelSource: source,
      count: sortedItems.length,
      avgSimilarity,
      items: sortedItems,
    });
  }

  groups.sort(
    (a, b) =>
      b.count - a.count ||
      a.label.localeCompare(b.label) ||
      a.id.localeCompare(b.id)
  );

  return {
    groups,
    singletons: sortItemsRecency(singletons),
  };
}

interface GroupsCacheKey {
  docCount: number;
  maxUpdatedAtMs: number;
  vecCount: number;
  preferredModelId: string | null;
  thresholdOverride: number | null;
}

export class DocumentGroupingEngine {
  private readonly db: SqlDatabase;
  private cacheKey: GroupsCacheKey | null = null;
  private cachedResult: DocumentGroupsResult | null = null;

  constructor(db: SqlDatabase) {
    this.db = db;
  }

  invalidate(): void {
    this.cacheKey = null;
    this.cachedResult = null;
  }

  getCachedGroup(groupId: string): DocumentGroup | null {
    if (!this.cachedResult) return null;
    return this.cachedResult.groups.find((g) => g.id === groupId) ?? null;
  }

  async computeGroups(options?: {
    preferredModelId?: string | null;
    threshold?: number;
    force?: boolean;
  }): Promise<DocumentGroupsResult> {
    const preferredModelId = options?.preferredModelId ?? null;
    const thresholdOverride =
      typeof options?.threshold === 'number' ? options.threshold : null;

    const stats = await this.db.getFirst<{
      doc_count: number;
      max_updated: number | null;
    }>(
      'SELECT COUNT(*) AS doc_count, MAX(updated_at_ms) AS max_updated FROM documents'
    );
    const vecStats = await this.db.getFirst<{ vec_count: number }>(
      this.db.hasVec0
        ? 'SELECT COUNT(*) AS vec_count FROM documents_vec'
        : 'SELECT COUNT(*) AS vec_count FROM documents_vec_fallback'
    );

    const nextKey: GroupsCacheKey = {
      docCount: stats?.doc_count ?? 0,
      maxUpdatedAtMs: stats?.max_updated ?? 0,
      vecCount: vecStats?.vec_count ?? 0,
      preferredModelId,
      thresholdOverride,
    };

    if (
      !options?.force &&
      this.cachedResult &&
      this.cacheKey &&
      this.cacheKey.docCount === nextKey.docCount &&
      this.cacheKey.maxUpdatedAtMs === nextKey.maxUpdatedAtMs &&
      this.cacheKey.vecCount === nextKey.vecCount &&
      this.cacheKey.preferredModelId === nextKey.preferredModelId &&
      this.cacheKey.thresholdOverride === nextKey.thresholdOverride
    ) {
      return this.cachedResult;
    }

    const docs = await this.db.getAll<DocumentRow>(
      'SELECT * FROM documents ORDER BY id ASC'
    );

    const firstPhotos = await this.db.getAll<DocumentPhotoRow>(
      `SELECT p.*
       FROM document_photos p
       JOIN (
         SELECT document_id, MIN(page_order) AS min_order
         FROM document_photos
         GROUP BY document_id
       ) first_p
         ON first_p.document_id = p.document_id
        AND first_p.min_order = p.page_order`
    );
    const photoMap = new Map<number, DocumentPhotoRow>(
      firstPhotos.map((p) => [p.document_id, p])
    );

    const itemMap = new Map<number, GroupedDocumentItem>();
    for (const doc of docs) {
      itemMap.set(doc.id, {
        document: doc,
        firstPhoto: photoMap.get(doc.id) ?? null,
      });
    }

    // Load vectors + model ids
    const vecRows = this.db.hasVec0
      ? await this.db.getAll<{
          document_id: number;
          embedding: Uint8Array;
          model_id: string | null;
        }>(
          `SELECT v.document_id, v.embedding, d.embedding_model_id AS model_id
           FROM documents_vec v
           JOIN documents d ON d.id = v.document_id`
        )
      : await this.db.getAll<{
          document_id: number;
          embedding: Uint8Array;
          model_id: string;
        }>(
          `SELECT v.document_id, v.embedding, v.model_id
           FROM documents_vec_fallback v
           JOIN documents d ON d.id = v.document_id`
        );

    const modelCounts = new Map<string, number>();
    const vecMap = new Map<number, { vector: Float32Array; modelId: string }>();
    for (const row of vecRows) {
      const modelId = row.model_id ?? 'unknown';
      modelCounts.set(modelId, (modelCounts.get(modelId) ?? 0) + 1);
      vecMap.set(row.document_id, {
        vector: bytesToFloat32(row.embedding),
        modelId,
      });
    }

    // Choose activeModelId: preferredModelId (if present) or dominant model
    let activeModelId: string | null = null;
    if (preferredModelId && modelCounts.has(preferredModelId)) {
      activeModelId = preferredModelId;
    } else if (modelCounts.size > 0) {
      activeModelId = Array.from(modelCounts.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    }

    const threshold =
      thresholdOverride ?? getDefaultSimilarityThreshold(activeModelId);

    const entries: ClusterEntry[] = [];
    const nonClustered: GroupedDocumentItem[] = [];
    let pendingEmbeddingCount = 0;
    let mismatchedModelCount = 0;

    for (const doc of docs) {
      const item = itemMap.get(doc.id)!;
      const vecEntry = vecMap.get(doc.id);
      if (!vecEntry) {
        pendingEmbeddingCount += 1;
        nonClustered.push(item);
        continue;
      }
      if (activeModelId && vecEntry.modelId !== activeModelId) {
        mismatchedModelCount += 1;
        nonClustered.push(item);
        continue;
      }
      entries.push({ item, vector: vecEntry.vector });
    }

    const { groups, singletons } = clusterDocumentsByCentroid(entries, {
      threshold,
      minGroupSize: 2,
    });

    const result: DocumentGroupsResult = {
      groups,
      ungrouped: sortItemsRecency([...singletons, ...nonClustered]),
      pendingEmbeddingCount,
      mismatchedModelCount,
      activeModelId,
      threshold,
      computedAtMs: Date.now(),
    };

    this.cacheKey = nextKey;
    this.cachedResult = result;
    return result;
  }
}
