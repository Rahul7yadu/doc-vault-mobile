/**
 * Abstract filesystem adapter for the Vault's no-backup media root.
 * Implemented by ExpoFsAdapter on Android/iOS and a Node temp-dir adapter in tests.
 */

export interface FileInfo {
  exists: boolean;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
}

export interface VaultFilesystem {
  /** Absolute runtime root for relative Vault keys (never persisted in SQLite). */
  readonly vaultRoot: string;
  /** Temporary directory for ephemeral outbound API copies & viewer files (auto-wiped). */
  readonly tempRoot: string;

  ensureDir(relativeOrAbsPath: string): Promise<void>;
  readBytes(absPath: string): Promise<Uint8Array>;
  writeBytes(absPath: string, data: Uint8Array): Promise<void>;
  /** Atomic rename within the same filesystem volume. */
  moveAtomic(srcAbsPath: string, destAbsPath: string): Promise<void>;
  /** Unlink file if present; must silently ignore ENOENT. */
  deleteIfExists(absPath: string): Promise<void>;
  stat(absPath: string): Promise<FileInfo>;
  /** Recursively list all files (relative paths using '/' separator) beneath dirAbsPath. */
  listFilesRecursive(dirAbsPath: string): Promise<string[]>;
  /** Set platform protection class where applicable (no-op on Android/Node). */
  markProtectedAndNoBackup?(absPath: string, protectionClass: 'classA' | 'classC'): Promise<void>;
}

export function joinVaultPath(root: string, relativeKey: string): string {
  const cleanRoot = root.replace(/\/+$/, '');
  const cleanKey = relativeKey.replace(/^\/+/, '');
  if (cleanKey.includes('..') || cleanKey.includes('\\')) {
    throw new Error(`Unsafe relative Vault key: ${relativeKey}`);
  }
  return `${cleanRoot}/${cleanKey}`;
}

/** Canonical relative Vault key builders (ADR-0001). */
export function buildMediaVaultKey(docUuid: string, photoUuid: string): string {
  assertSafeUuidSegment(docUuid, 'docUuid');
  assertSafeUuidSegment(photoUuid, 'photoUuid');
  return `media/${docUuid}/${photoUuid}.enc`;
}

export function buildThumbVaultKey(docUuid: string, photoUuid: string): string {
  assertSafeUuidSegment(docUuid, 'docUuid');
  assertSafeUuidSegment(photoUuid, 'photoUuid');
  return `thumbs/${docUuid}/${photoUuid}.thumb.enc`;
}

function assertSafeUuidSegment(seg: string, label: string): void {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(seg)) {
    throw new Error(`Invalid ${label} segment for Vault key: ${seg}`);
  }
}
