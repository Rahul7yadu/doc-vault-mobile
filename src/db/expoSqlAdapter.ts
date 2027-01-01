import * as SQLite from 'expo-sqlite';
import {
  buildSqlCipherKeyPragma,
  buildVec0Ddl,
  CORE_SCHEMA_DDL,
  SQLITE_INIT_PRAGMAS_AFTER_KEY,
} from './ddl.ts';
import type { RunResult, SqlBindValue, SqlDatabase } from './sqlAdapter.ts';
import { DEFAULT_EMBEDDING_DIM } from '../domain/types.ts';

/**
 * Production SQLCipher 4 + sqlite-vec adapter for React Native (Expo SDK 58).
 * Enforces the mandatory connection init order (ADR-0002, mvp-spec §6.1):
 *   1. PRAGMA key = "x'<64-hex>'"
 *   2. PRAGMA cipher_page_size = 4096
 *   3. Verify key immediately: SELECT count(*) FROM sqlite_master
 *   4. Load statically bundled sqlite-vec extension
 *   5. WAL, synchronous = NORMAL, foreign_keys = ON, busy_timeout = 5000
 */

export class ExpoSqlAdapter implements SqlDatabase {
  private readonly db: SQLite.SQLiteDatabase;
  readonly hasVec0: boolean;
  readonly isEncrypted: boolean;
  readonly dbPath: string;
  private txChain: Promise<void> = Promise.resolve();

  private constructor(
    db: SQLite.SQLiteDatabase,
    options: { hasVec0: boolean; isEncrypted: boolean; dbPath: string }
  ) {
    this.db = db;
    this.hasVec0 = options.hasVec0;
    this.isEncrypted = options.isEncrypted;
    this.dbPath = options.dbPath;
  }

  static async open(params: {
    dbName?: string;
    dbKeyHex: string;
    embeddingDim?: number;
  }): Promise<ExpoSqlAdapter> {
    const dbName = params.dbName ?? 'docvault.db';
    const embeddingDim = params.embeddingDim ?? DEFAULT_EMBEDDING_DIM;
    const db = await SQLite.openDatabaseAsync(dbName);

    // 1. Check whether SQLCipher is compiled into the active build
    const cipherRow = await db.getFirstAsync<{ cipher_version?: string }>(
      'PRAGMA cipher_version;'
    );
    const isEncrypted = Boolean(cipherRow?.cipher_version);

    if (isEncrypted) {
      // Must precede every other query or extension load
      await db.execAsync(buildSqlCipherKeyPragma(params.dbKeyHex));
      await db.execAsync('PRAGMA cipher_page_size = 4096;');
    } else if (!__DEV__) {
      await db.closeAsync();
      throw new Error(
        'SQLCipher is not active in production build! Rebuild with expo-sqlite useSQLCipher: true.'
      );
    }

    // 2. Verify key immediately (throws SQLITE_NOTADB on wrong key / corruption)
    await db.getFirstAsync<{ c: number }>('SELECT count(*) AS c FROM sqlite_master;');

    // 3. Load statically bundled sqlite-vec extension (iOS bans runtime dlopen)
    let hasVec0 = false;
    try {
      const bundled = (
        SQLite as unknown as {
          bundledExtensions?: Record<
            string,
            { libPath: string; entryPoint?: string }
          >;
        }
      ).bundledExtensions;
      const vecExt = bundled?.['sqlite-vec'];
      if (vecExt) {
        await db.loadExtensionAsync(vecExt.libPath, vecExt.entryPoint);
        hasVec0 = true;
      }
    } catch {
      // Keep running with documents_vec_fallback if extension isn't bundled in dev build
      hasVec0 = false;
    }

    // 4. Reliability & concurrency pragmas (foreign_keys MUST be set per connection)
    for (const pragma of SQLITE_INIT_PRAGMAS_AFTER_KEY) {
      await db.execAsync(pragma);
    }

    // 5. Run core idempotent DDL (+ vec0 if available)
    await db.execAsync(CORE_SCHEMA_DDL);
    if (hasVec0) {
      await db.execAsync(buildVec0Ddl(embeddingDim));
    }

    return new ExpoSqlAdapter(db, {
      hasVec0,
      isEncrypted,
      dbPath: db.databasePath,
    });
  }

  async exec(sql: string): Promise<void> {
    await this.db.execAsync(sql);
  }

  async run(sql: string, params: SqlBindValue[] = []): Promise<RunResult> {
    const res = await this.db.runAsync(sql, params as SQLite.SQLiteBindParams);
    return {
      lastInsertRowId: Number(res.lastInsertRowId),
      changes: Number(res.changes),
    };
  }

  async getFirst<T>(sql: string, params: SqlBindValue[] = []): Promise<T | null> {
    const row = await this.db.getFirstAsync<T>(sql, params as SQLite.SQLiteBindParams);
    return row ?? null;
  }

  async getAll<T>(sql: string, params: SqlBindValue[] = []): Promise<T[]> {
    return this.db.getAllAsync<T>(sql, params as SQLite.SQLiteBindParams);
  }

  async withTransaction<T>(fn: (tx: SqlDatabase) => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.txChain;
    this.txChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;

    try {
      await this.db.execAsync('BEGIN IMMEDIATE;');
      try {
        const result = await fn(this);
        await this.db.execAsync('COMMIT;');
        return result;
      } catch (err) {
        try {
          await this.db.execAsync('ROLLBACK;');
        } catch {
          // ignore secondary rollback failure
        }
        throw err;
      }
    } finally {
      release();
    }
  }

  async close(): Promise<void> {
    await this.db.closeAsync();
  }
}
