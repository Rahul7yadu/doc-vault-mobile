import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from './bytes.ts';

/**
 * Exact SHA-256 hash & 64-bit dHash perceptual hash helpers (mvp-spec §4).
 */

export function sha256Bytes(data: Uint8Array): Uint8Array {
  return sha256(data);
}

export function sha256Hex(data: Uint8Array): string {
  return bytesToHex(sha256(data));
}

/**
 * Computes a 64-bit difference hash (dHash) from a 9x8 (72-pixel) grayscale sample.
 * Returned as a 16-char lowercase hex string to avoid JS 53-bit integer precision loss.
 */
export function computeDHashFromGray9x8(gray72: Uint8Array): string {
  if (gray72.length !== 72) {
    throw new Error(`dHash expects 72 grayscale pixels (9x8), got ${gray72.length}`);
  }
  const out = new Uint8Array(8);
  for (let row = 0; row < 8; row++) {
    let byte = 0;
    for (let col = 0; col < 8; col++) {
      const left = gray72[row * 9 + col];
      const right = gray72[row * 9 + col + 1];
      if (left > right) {
        byte |= 1 << (7 - col);
      }
    }
    out[row] = byte;
  }
  return bytesToHex(out);
}

/**
 * Downsamples an RGBA buffer (width x height x 4) into a 9x8 grayscale grid
 * via area averaging, then computes its 64-bit dHash hex string.
 */
export function computeDHashFromRgba(
  rgba: Uint8Array,
  width: number,
  height: number
): string {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    throw new Error('Invalid RGBA buffer dimensions for dHash');
  }
  const gray = new Uint8Array(72);
  for (let gy = 0; gy < 8; gy++) {
    const y0 = Math.floor((gy * height) / 8);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / 8));
    for (let gx = 0; gx < 9; gx++) {
      const x0 = Math.floor((gx * width) / 9);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / 9));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const idx = (y * width + x) * 4;
          sum += 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
          count++;
        }
      }
      gray[gy * 9 + gx] = Math.round(sum / count);
    }
  }
  return computeDHashFromGray9x8(gray);
}

const POPCOUNT_NIBBLE = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/**
 * Computes Hamming distance between two 64-bit hex dHashes (0..64).
 */
export function hammingDistanceHex64(aHex: string, bHex: string): number {
  const a = hexToBytes(aHex);
  const b = hexToBytes(bHex);
  if (a.length !== 8 || b.length !== 8) {
    throw new Error('Expected two 16-char (64-bit) hex hashes');
  }
  let dist = 0;
  for (let i = 0; i < 8; i++) {
    const x = a[i] ^ b[i];
    dist += POPCOUNT_NIBBLE[x & 0x0f] + POPCOUNT_NIBBLE[(x >> 4) & 0x0f];
  }
  return dist;
}

/** Default candidate threshold pending empirical spike tuning (mvp-spec §10). */
export const DEFAULT_NEAR_DUPLICATE_HAMMING_THRESHOLD = 8;
