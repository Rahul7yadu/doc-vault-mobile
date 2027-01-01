import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import type { FileInfo, VaultFilesystem } from '../../src/storage/fsAdapter.ts';
import type { RunResult, SqlBindValue, SqlDatabase } from '../../src/db/sqlAdapter.ts';
import { CORE_SCHEMA_DDL, SQLITE_INIT_PRAGMAS_AFTER_KEY } from '../../src/db/ddl.ts';
import { bytesToHex, getRandomBytes } from '../../src/crypto/bytes.ts';
import type { VaultKeyRing } from '../../src/crypto/keys.ts';

export async function createTempDir(prefix = 'docvault-test-'): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

export class NodeFsAdapter implements VaultFilesystem {
  readonly vaultRoot: string;
  readonly tempRoot: string;

  constructor(baseDir: string) {
    this.vaultRoot = path.join(baseDir, 'vault');
    this.tempRoot = path.join(baseDir, 'tmp');
  }

  async ensureDir(relativeOrAbsPath: string): Promise<void> {
    const target = path.isAbsolute(relativeOrAbsPath)
      ? relativeOrAbsPath
      : path.join(this.vaultRoot, relativeOrAbsPath);
    await fs.mkdir(target, { recursive: true });
  }

  async readBytes(absPath: string): Promise<Uint8Array> {
    const buf = await fs.readFile(absPath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
  }

  async writeBytes(absPath: string, data: Uint8Array): Promise<void> {
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, data);
  }

  async moveAtomic(srcAbsPath: string, destAbsPath: string): Promise<void> {
    await fs.mkdir(path.dirname(destAbsPath), { recursive: true });
    await fs.rename(srcAbsPath, destAbsPath);
  }

  async deleteIfExists(absPath: string): Promise<void> {
    try {
      await fs.unlink(absPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  async stat(absPath: string): Promise<FileInfo> {
    try {
      const s = await fs.stat(absPath);
      return {
        exists: true,
        isDirectory: s.isDirectory(),
        size: s.size,
        mtimeMs: s.mtimeMs,
      };
    } catch {
      return { exists: false, isDirectory: false, size: 0, mtimeMs: 0 };
    }
  }

  async listFilesRecursive(dirAbsPath: string): Promise<string[]> {
    const results: string[] = [];
    const walk = async (cur: string, prefix: string) => {
      let entries;
      try {
        entries = await fs.readdir(cur, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        const full = path.join(cur, e.name);
        if (e.isDirectory()) {
          await walk(full, rel);
        } else {
          results.push(rel);
        }
      }
    };
    await walk(dirAbsPath, '');
    return results;
  }
}

export class NodeSqliteAdapter implements SqlDatabase {
  private readonly db: DatabaseSync;
  readonly hasVec0 = false;
  readonly isEncrypted = false;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    for (const p of SQLITE_INIT_PRAGMAS_AFTER_KEY) {
      this.db.exec(p);
    }
    this.db.exec(CORE_SCHEMA_DDL);
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async run(sql: string, params: SqlBindValue[] = []): Promise<RunResult> {
    const stmt = this.db.prepare(sql);
    const res = stmt.run(...(params as (string | number | bigint | Uint8Array | null)[]));
    return {
      lastInsertRowId: Number(res.lastInsertRowid),
      changes: Number(res.changes),
    };
  }

  async getFirst<T>(sql: string, params: SqlBindValue[] = []): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...(params as (string | number | bigint | Uint8Array | null)[]));
    return (row as T | undefined) ?? null;
  }

  async getAll<T>(sql: string, params: SqlBindValue[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(
      ...(params as (string | number | bigint | Uint8Array | null)[])
    ) as T[];
  }

  async withTransaction<T>(fn: (tx: SqlDatabase) => Promise<T>): Promise<T> {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn(this);
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

export function createTestKeyRing(): VaultKeyRing {
  const keys = new Map<number, Uint8Array>([[1, getRandomBytes(32)]]);
  return {
    dbKeyHex: bytesToHex(getRandomBytes(32)),
    activeMediaKeyVersion: 1,
    getMediaKey(v: number) {
      const k = keys.get(v);
      if (!k) throw new Error(`Missing key v${v}`);
      return k;
    },
  };
}
