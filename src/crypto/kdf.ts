import { argon2idAsync } from '@noble/hashes/argon2.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { getRandomBytes, utf8ToBytes } from './bytes.ts';

/**
 * Passphrase KDF for portable .docvault backup archives (ADR-0004, OWASP baselines):
 * - Preferred: Argon2id (m = 19 MiB = 19456 KiB, t = 2, p = 1)
 * - Fallback:  scrypt   (N = 2^17 = 131072, r = 8, p = 1)
 */

export type KdfParams =
  | {
      algorithm: 'argon2id';
      m: number; // KiB
      t: number;
      p: number;
      dkLen: number;
    }
  | {
      algorithm: 'scrypt';
      N: number;
      r: number;
      p: number;
      dkLen: number;
    };

export const OWASP_ARGON2ID_PARAMS: KdfParams = {
  algorithm: 'argon2id',
  m: 19_456, // 19 MiB
  t: 2,
  p: 1,
  dkLen: 32,
};

export const OWASP_SCRYPT_PARAMS: KdfParams = {
  algorithm: 'scrypt',
  N: 131_072, // 2^17
  r: 8,
  p: 1,
  dkLen: 32,
};

export function generateKdfSalt(): Uint8Array {
  return getRandomBytes(16);
}

export async function deriveKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  params: KdfParams = OWASP_ARGON2ID_PARAMS
): Promise<Uint8Array> {
  if (passphrase.length < 8) {
    throw new Error('Backup passphrase must be at least 8 characters long.');
  }
  if (salt.length < 16) {
    throw new Error('KDF salt must be at least 16 bytes.');
  }
  const passwordBytes = utf8ToBytes(passphrase);

  if (params.algorithm === 'argon2id') {
    return argon2idAsync(passwordBytes, salt, {
      m: params.m,
      t: params.t,
      p: params.p,
      dkLen: params.dkLen,
      asyncTick: 10,
    });
  }

  return scryptAsync(passwordBytes, salt, {
    N: params.N,
    r: params.r,
    p: params.p,
    dkLen: params.dkLen,
    maxmem: 256 * 1024 * 1024,
    asyncTick: 10,
  });
}
