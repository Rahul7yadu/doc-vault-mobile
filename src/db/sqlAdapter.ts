/**
 * Minimal async SQL database adapter shared between:
 * - ExpoSqlAdapter (SQLCipher 4 + statically bundled sqlite-vec on Android/iOS)
 * - NodeSqliteAdapter (built-in node:sqlite DatabaseSync in automated tests)
 */

export type SqlBindValue = string | number | bigint | Uint8Array | null;

export interface RunResult {
  lastInsertRowId: number;
  changes: number;
}

export interface SqlDatabase {
  /** True when the native sqlite-vec `vec0` extension is loaded on this connection. */
  readonly hasVec0: boolean;
  /** True when SQLCipher page encryption is active. */
  readonly isEncrypted: boolean;
  /** Active database file path (for VACUUM INTO backup snapshots). */
  readonly dbPath: string;

  exec(sql: string): Promise<void>;
  run(sql: string, params?: SqlBindValue[]): Promise<RunResult>;
  getFirst<T>(sql: string, params?: SqlBindValue[]): Promise<T | null>;
  getAll<T>(sql: string, params?: SqlBindValue[]): Promise<T[]>;
  /** Executes callback inside a serialized BEGIN IMMEDIATE transaction. */
  withTransaction<T>(fn: (tx: SqlDatabase) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
