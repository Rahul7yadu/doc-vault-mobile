import { Directory, File, Paths } from 'expo-file-system';
import type { FileInfo, VaultFilesystem } from './fsAdapter.ts';

/**
 * Expo FileSystem implementation backed by app-private no-backup storage:
 * - Android: paired with data_extraction_rules.xml (excludes cloud-backup & device-transfer)
 * - iOS: under Library/Application Support (Class C via app entitlements; excluded from backup)
 */

export class ExpoFsAdapter implements VaultFilesystem {
  readonly vaultRoot: string;
  readonly tempRoot: string;

  constructor(subDirName: string = 'docvault') {
    const baseDocUri = Paths.document.uri.replace(/\/+$/, '');
    const baseCacheUri = Paths.cache.uri.replace(/\/+$/, '');
    this.vaultRoot = `${baseDocUri}/${subDirName}`;
    this.tempRoot = `${baseCacheUri}/viewer_tmp`;
  }

  async ensureDir(relativeOrAbsPath: string): Promise<void> {
    const abs = relativeOrAbsPath.startsWith('file://')
      ? relativeOrAbsPath
      : `${this.vaultRoot}/${relativeOrAbsPath.replace(/^\/+/, '')}`;
    const dir = new Directory(abs);
    if (!dir.exists) {
      dir.create({ intermediates: true, idempotent: true });
    }
  }

  async readBytes(absPath: string): Promise<Uint8Array> {
    const file = new File(absPath);
    return file.bytes();
  }

  async writeBytes(absPath: string, data: Uint8Array): Promise<void> {
    const parent = absPath.slice(0, absPath.lastIndexOf('/'));
    if (parent) {
      const dir = new Directory(parent);
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    }
    const file = new File(absPath);
    if (!file.exists) {
      file.create({ intermediates: true, overwrite: true });
    }
    file.write(data);
  }

  async moveAtomic(srcAbsPath: string, destAbsPath: string): Promise<void> {
    const parent = destAbsPath.slice(0, destAbsPath.lastIndexOf('/'));
    if (parent) {
      const dir = new Directory(parent);
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    }
    const src = new File(srcAbsPath);
    const dest = new File(destAbsPath);
    if (dest.exists) {
      dest.delete();
    }
    src.move(dest);
  }

  async deleteIfExists(absPath: string): Promise<void> {
    try {
      const file = new File(absPath);
      if (file.exists) {
        file.delete();
      }
    } catch {
      // Ignore ENOENT / already deleted
    }
  }

  async stat(absPath: string): Promise<FileInfo> {
    try {
      const file = new File(absPath);
      if (file.exists) {
        return {
          exists: true,
          isDirectory: false,
          size: file.size ?? 0,
          mtimeMs: file.modificationTime ?? Date.now(),
        };
      }
      const dir = new Directory(absPath);
      if (dir.exists) {
        return {
          exists: true,
          isDirectory: true,
          size: 0,
          mtimeMs: Date.now(),
        };
      }
    } catch {
      // Treat inaccessible as missing
    }
    return { exists: false, isDirectory: false, size: 0, mtimeMs: 0 };
  }

  async listFilesRecursive(dirAbsPath: string): Promise<string[]> {
    const root = new Directory(dirAbsPath);
    if (!root.exists) return [];
    const results: string[] = [];

    const walk = (dir: Directory, prefix: string) => {
      for (const entry of dir.list()) {
        const name = entry.name;
        const rel = prefix ? `${prefix}/${name}` : name;
        if (entry instanceof Directory) {
          walk(entry, rel);
        } else {
          results.push(rel);
        }
      }
    };

    walk(root, '');
    return results;
  }

  async markProtectedAndNoBackup(
    _absPath: string,
    _protectionClass: 'classA' | 'classC'
  ): Promise<void> {
    // Enforced globally by plugins/withVaultPrivacy.js:
    // - Android: allowBackup="false" + data_extraction_rules.xml
    // - iOS: NSFileProtectionCompleteUntilFirstUserAuthentication entitlement
    // Ephemeral viewer_tmp files are explicitly wiped on launch/background.
  }
}
