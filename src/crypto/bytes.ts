/**
 * Pure Uint8Array binary utilities (works identically in React Native/Hermes and Node.js).
 */

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function utf8ToBytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let result = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    result +=
      BASE64_CHARS[(n >> 18) & 63] +
      BASE64_CHARS[(n >> 12) & 63] +
      BASE64_CHARS[(n >> 6) & 63] +
      BASE64_CHARS[n & 63];
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8);
    result += BASE64_CHARS[(n >> 18) & 63] + BASE64_CHARS[(n >> 12) & 63];
    result += i + 1 < bytes.length ? BASE64_CHARS[(n >> 6) & 63] : '=';
    result += '=';
  }
  return result;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s]/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) {
    throw new Error('Invalid base64 length');
  }
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - pad);

  const lookup = (c: string): number => {
    const code = c.charCodeAt(0);
    if (code >= 65 && code <= 90) return code - 65;
    if (code >= 97 && code <= 122) return code - 71;
    if (code >= 48 && code <= 57) return code + 4;
    if (code === 43) return 62;
    if (code === 47) return 63;
    if (code === 61) return 0;
    throw new Error(`Invalid base64 character: ${c}`);
  };

  let outIdx = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (lookup(clean[i]) << 18) |
      (lookup(clean[i + 1]) << 12) |
      (lookup(clean[i + 2]) << 6) |
      lookup(clean[i + 3]);
    out[outIdx++] = (n >> 16) & 255;
    if (outIdx < out.length) out[outIdx++] = (n >> 8) & 255;
    if (outIdx < out.length) out[outIdx++] = n & 255;
  }
  return out;
}

export function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function float32ToBytes(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength).slice();
}

export function bytesToFloat32(bytes: Uint8Array): Float32Array {
  if (bytes.byteLength % 4 !== 0) {
    throw new Error('Vector byte length must be a multiple of 4');
  }
  const copy = bytes.slice();
  return new Float32Array(copy.buffer);
}

type CsprngFillFn = (arr: Uint8Array) => Uint8Array;

let registeredCsprng: CsprngFillFn | null = null;

/**
 * Registers a platform CSPRNG (e.g. `expo-crypto`'s `getRandomValues` on React Native / Hermes)
 * so pure modules and Node.js tests both stay dependency-free.
 */
export function registerCsprng(fn: CsprngFillFn | null): void {
  registeredCsprng = fn;
  if (!fn) return;
  const g = globalThis as {
    crypto?: { getRandomValues?: <T extends ArrayBufferView>(arr: T) => T };
  };
  if (!g.crypto) {
    g.crypto = {
      getRandomValues: <T extends ArrayBufferView>(arr: T): T => {
        const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
        fn(view);
        return arr;
      },
    };
  } else if (typeof g.crypto.getRandomValues !== 'function') {
    g.crypto.getRandomValues = <T extends ArrayBufferView>(arr: T): T => {
      const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      fn(view);
      return arr;
    };
  }
}

/**
 * Cryptographically strong random bytes using the registered platform CSPRNG
 * (expo-crypto on Hermes/RN) or global Web Crypto API (Node.js / web).
 */
export function getRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  if (registeredCsprng) {
    return registeredCsprng(out);
  }
  const c = (globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } }).crypto;
  if (c && typeof c.getRandomValues === 'function') {
    return c.getRandomValues(out);
  }
  throw new Error(
    'CSPRNG is not available. Ensure registerCsprng(Crypto.getRandomValues) ran at app startup.'
  );
}

export function generateUuidV4(): string {
  const b = getRandomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant RFC 4122
  const hex = bytesToHex(b);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Zeroes out a mutable byte array containing key material (best-effort hygiene).
 */
export function wipeBytes(bytes: Uint8Array): void {
  bytes.fill(0);
}
