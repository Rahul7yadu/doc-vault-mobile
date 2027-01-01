import * as ExpoCrypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { bytesToHex, getRandomBytes, hexToBytes, registerCsprng } from './bytes.ts';
import { KEY_LENGTH } from './envelope.ts';

// Hermes / React Native does not expose globalThis.crypto.getRandomValues by default.
// Wire expo-crypto's native CSPRNG before generating any DEK, nonce, salt, or UUID.
registerCsprng((arr) => ExpoCrypto.getRandomValues(arr));

/**
 * Hardware-backed Vault key hierarchy (ADR-0004):
 * - Android: Keystore-backed SecureStore
 * - iOS: Keychain (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`) so encrypted Vault DB &
 *   media remain readable to cold-launched BGProcessingTask jobs while locked.
 *
 * Only small 256-bit DEKs are persisted in SecureStore (respecting iOS Keychain sizing).
 */

const DB_KEY_STORAGE_KEY = 'docvault.dek.sqlite.v1';
const MEDIA_KEY_PREFIX = 'docvault.dek.media.v';
const ACTIVE_MEDIA_KEY_VERSION_KEY = 'docvault.dek.media.active_version';

const SECURE_STORE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export interface VaultKeyRing {
  /** 64-char hex raw 256-bit key for SQLCipher PRAGMA key = "x'...'". */
  readonly dbKeyHex: string;
  /** Currently active media DEK version ID (uint16). */
  readonly activeMediaKeyVersion: number;
  /** Look up a media DEK by envelope key_id (supports seamless rotation). */
  getMediaKey(version: number): Uint8Array;
}

export async function loadOrCreateVaultKeyRing(): Promise<VaultKeyRing> {
  // 1. SQLite DEK (64 hex chars = 32 bytes)
  let dbKeyHex = await SecureStore.getItemAsync(DB_KEY_STORAGE_KEY, SECURE_STORE_OPTIONS);
  if (!dbKeyHex) {
    dbKeyHex = bytesToHex(getRandomBytes(KEY_LENGTH));
    await SecureStore.setItemAsync(DB_KEY_STORAGE_KEY, dbKeyHex, SECURE_STORE_OPTIONS);
  }
  if (!/^[0-9a-fA-F]{64}$/.test(dbKeyHex)) {
    throw new Error('Stored SQLCipher DEK is corrupted or invalid length.');
  }

  // 2. Active media DEK version
  const versionRaw = await SecureStore.getItemAsync(
    ACTIVE_MEDIA_KEY_VERSION_KEY,
    SECURE_STORE_OPTIONS
  );
  const activeVersion = versionRaw ? parseInt(versionRaw, 10) : 1;
  if (!Number.isInteger(activeVersion) || activeVersion < 1 || activeVersion > 65535) {
    throw new Error('Stored active media key version is invalid.');
  }

  const keyCache = new Map<number, Uint8Array>();

  // Load all versions 1..activeVersion so older envelopes continue decrypting
  for (let v = 1; v <= activeVersion; v++) {
    const slot = `${MEDIA_KEY_PREFIX}${v}`;
    let hex = await SecureStore.getItemAsync(slot, SECURE_STORE_OPTIONS);
    if (!hex && v === activeVersion) {
      hex = bytesToHex(getRandomBytes(KEY_LENGTH));
      await SecureStore.setItemAsync(slot, hex, SECURE_STORE_OPTIONS);
      await SecureStore.setItemAsync(
        ACTIVE_MEDIA_KEY_VERSION_KEY,
        String(activeVersion),
        SECURE_STORE_OPTIONS
      );
    }
    if (hex) {
      const bytes = hexToBytes(hex);
      if (bytes.length !== KEY_LENGTH) {
        throw new Error(`Stored media DEK v${v} has invalid length (${bytes.length}).`);
      }
      keyCache.set(v, bytes);
    }
  }

  return {
    dbKeyHex,
    activeMediaKeyVersion: activeVersion,
    getMediaKey(version: number): Uint8Array {
      const key = keyCache.get(version);
      if (!key) {
        throw new Error(`Media DEK version ${version} is not available in keystore.`);
      }
      return key;
    },
  };
}

/**
 * Generates a brand-new media DEK version for forward rotation.
 * Existing envelopes retain their old `key_id` until re-encrypted or exported.
 */
export async function rotateActiveMediaKey(): Promise<number> {
  const versionRaw = await SecureStore.getItemAsync(
    ACTIVE_MEDIA_KEY_VERSION_KEY,
    SECURE_STORE_OPTIONS
  );
  const nextVersion = (versionRaw ? parseInt(versionRaw, 10) : 1) + 1;
  if (nextVersion > 65535) {
    throw new Error('Media key version space exhausted.');
  }
  const newHex = bytesToHex(getRandomBytes(KEY_LENGTH));
  await SecureStore.setItemAsync(
    `${MEDIA_KEY_PREFIX}${nextVersion}`,
    newHex,
    SECURE_STORE_OPTIONS
  );
  await SecureStore.setItemAsync(
    ACTIVE_MEDIA_KEY_VERSION_KEY,
    String(nextVersion),
    SECURE_STORE_OPTIONS
  );
  return nextVersion;
}
