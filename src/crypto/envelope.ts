import { gcm } from '@noble/ciphers/aes.js';
import { concatBytes, getRandomBytes, utf8ToBytes } from './bytes.ts';

/**
 * Whole-file AES-256-GCM envelope (ADR-0001, ADR-0004, NIST SP 800-38D):
 *   [version: 1B] [key_id: 2B big-endian] [nonce: 12B] [ciphertext] [auth_tag: 16B]
 *
 * Total overhead = 1 + 2 + 12 + 16 = 31 bytes.
 * Strict unique 96-bit (12-byte) IV per encryption invocation.
 * AAD binds ciphertext to its logical Vault key + document/photo UUIDs so files
 * cannot be swapped between Document rows undetected.
 */

export const ENVELOPE_VERSION = 1;
export const NONCE_LENGTH = 12;
export const TAG_LENGTH = 16;
export const HEADER_LENGTH = 1 + 2 + NONCE_LENGTH; // 15 bytes
export const KEY_LENGTH = 32; // AES-256

export interface EncryptedEnvelope {
  bytes: Uint8Array;
  nonce: Uint8Array;
  keyId: number;
  version: number;
}

export function buildMediaAad(
  vaultKey: string,
  docUuid: string,
  photoUuid: string
): Uint8Array {
  return utf8ToBytes(`docvault:v1|${vaultKey}|${docUuid}|${photoUuid}`);
}

export function encryptEnvelope(params: {
  plaintext: Uint8Array;
  key: Uint8Array;
  keyId: number;
  aad?: Uint8Array;
  nonceOverride?: Uint8Array;
}): EncryptedEnvelope {
  const { plaintext, key, keyId, aad } = params;
  if (key.length !== KEY_LENGTH) {
    throw new Error(`AES-256-GCM requires a 32-byte key (got ${key.length})`);
  }
  if (!Number.isInteger(keyId) || keyId < 0 || keyId > 0xffff) {
    throw new Error(`keyId must fit in uint16 (0..65535), got ${keyId}`);
  }
  const nonce = params.nonceOverride ?? getRandomBytes(NONCE_LENGTH);
  if (nonce.length !== NONCE_LENGTH) {
    throw new Error(`AES-GCM nonce must be 12 bytes (got ${nonce.length})`);
  }

  const cipher = gcm(key, nonce, aad);
  const sealed = cipher.encrypt(plaintext); // includes 16-byte GCM auth tag

  const header = new Uint8Array(HEADER_LENGTH);
  header[0] = ENVELOPE_VERSION;
  header[1] = (keyId >> 8) & 0xff;
  header[2] = keyId & 0xff;
  header.set(nonce, 3);

  return {
    bytes: concatBytes(header, sealed),
    nonce: nonce.slice(),
    keyId,
    version: ENVELOPE_VERSION,
  };
}

export function parseEnvelopeHeader(envelope: Uint8Array): {
  version: number;
  keyId: number;
  nonce: Uint8Array;
} {
  if (envelope.length < HEADER_LENGTH + TAG_LENGTH) {
    throw new Error(
      `Encrypted envelope too short (${envelope.length} bytes; min ${HEADER_LENGTH + TAG_LENGTH})`
    );
  }
  const version = envelope[0];
  if (version !== ENVELOPE_VERSION) {
    throw new Error(`Unsupported envelope version: ${version}`);
  }
  const keyId = (envelope[1] << 8) | envelope[2];
  const nonce = envelope.slice(3, 3 + NONCE_LENGTH);
  return { version, keyId, nonce };
}

export function decryptEnvelope(params: {
  envelope: Uint8Array;
  key: Uint8Array | ((keyId: number) => Uint8Array);
  aad?: Uint8Array;
}): Uint8Array {
  const { envelope, aad } = params;
  const { keyId, nonce } = parseEnvelopeHeader(envelope);
  const resolvedKey = typeof params.key === 'function' ? params.key(keyId) : params.key;
  if (resolvedKey.length !== KEY_LENGTH) {
    throw new Error(`AES-256-GCM requires a 32-byte key (got ${resolvedKey.length})`);
  }
  const sealed = envelope.slice(HEADER_LENGTH);
  const cipher = gcm(resolvedKey, nonce, aad);
  return cipher.decrypt(sealed);
}
