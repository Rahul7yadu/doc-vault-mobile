import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMediaAad,
  decryptEnvelope,
  encryptEnvelope,
  HEADER_LENGTH,
  TAG_LENGTH,
} from '../src/crypto/envelope.ts';
import {
  bytesToHex,
  getRandomBytes,
  registerCsprng,
  utf8ToBytes,
} from '../src/crypto/bytes.ts';
import {
  computeDHashFromRgba,
  hammingDistanceHex64,
  sha256Hex,
} from '../src/crypto/hash.ts';
import { deriveKeyFromPassphrase, generateKdfSalt } from '../src/crypto/kdf.ts';

describe('AES-256-GCM envelope', () => {
  it('round-trips plaintext with exact envelope overhead and AAD binding', () => {
    const key = getRandomBytes(32);
    const plaintext = utf8ToBytes('Sensitive passport front scan bytes');
    const aad = buildMediaAad('media/doc1/p1.enc', 'doc1', 'p1');

    const env = encryptEnvelope({ plaintext, key, keyId: 1, aad });
    assert.equal(env.bytes.length, plaintext.length + HEADER_LENGTH + TAG_LENGTH);
    assert.equal(env.version, 1);
    assert.equal(env.keyId, 1);
    assert.equal(env.nonce.length, 12);

    const decrypted = decryptEnvelope({ envelope: env.bytes, key, aad });
    assert.deepEqual(decrypted, plaintext);
  });

  it('rejects ciphertext swapped to a different Document/Photo AAD', () => {
    const key = getRandomBytes(32);
    const plaintext = utf8ToBytes('Receipt A');
    const aadA = buildMediaAad('media/docA/p1.enc', 'docA', 'p1');
    const aadB = buildMediaAad('media/docB/p1.enc', 'docB', 'p1');

    const env = encryptEnvelope({ plaintext, key, keyId: 1, aad: aadA });
    assert.throws(() => decryptEnvelope({ envelope: env.bytes, key, aad: aadB }));
  });

  it('rejects tampered ciphertext bytes', () => {
    const key = getRandomBytes(32);
    const plaintext = utf8ToBytes('Prescription scan');
    const aad = buildMediaAad('media/doc1/p1.enc', 'doc1', 'p1');
    const env = encryptEnvelope({ plaintext, key, keyId: 1, aad });
    const tampered = env.bytes.slice();
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(() => decryptEnvelope({ envelope: tampered, key, aad }));
  });

  it('generates distinct 96-bit nonces across calls', () => {
    const key = getRandomBytes(32);
    const pt = utf8ToBytes('same plaintext');
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const env = encryptEnvelope({ plaintext: pt, key, keyId: 1 });
      const hex = bytesToHex(env.nonce);
      assert.equal(seen.has(hex), false, 'duplicate nonce detected');
      seen.add(hex);
    }
  });

  it('supports key rotation lookup by key_id', () => {
    const key1 = getRandomBytes(32);
    const key2 = getRandomBytes(32);
    const ring = new Map([[1, key1], [2, key2]]);
    const env1 = encryptEnvelope({
      plaintext: utf8ToBytes('old'),
      key: key1,
      keyId: 1,
    });
    const env2 = encryptEnvelope({
      plaintext: utf8ToBytes('new'),
      key: key2,
      keyId: 2,
    });
    assert.deepEqual(
      decryptEnvelope({ envelope: env1.bytes, key: (id) => ring.get(id)! }),
      utf8ToBytes('old')
    );
    assert.deepEqual(
      decryptEnvelope({ envelope: env2.bytes, key: (id) => ring.get(id)! }),
      utf8ToBytes('new')
    );
  });
});

describe('Hashing & perceptual dHash', () => {
  it('computes deterministic SHA-256 hex', () => {
    const digest = sha256Hex(utf8ToBytes('doc-vault'));
    assert.equal(digest.length, 64);
    assert.equal(digest, sha256Hex(utf8ToBytes('doc-vault')));
  });

  it('computes 64-bit dHash and Hamming distance', () => {
    // Build a 9x8 horizontal gradient RGBA buffer
    const w = 9;
    const h = 8;
    const rgbaA = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const val = Math.floor((x / (w - 1)) * 255);
        const i = (y * w + x) * 4;
        rgbaA[i] = val;
        rgbaA[i + 1] = val;
        rgbaA[i + 2] = val;
        rgbaA[i + 3] = 255;
      }
    }
    const hashA = computeDHashFromRgba(rgbaA, w, h);
    assert.equal(hashA.length, 16);
    assert.equal(hammingDistanceHex64(hashA, hashA), 0);

    // Inverted gradient should have max Hamming distance (64)
    const rgbaB = new Uint8Array(w * h * 4);
    for (let i = 0; i < rgbaA.length; i += 4) {
      rgbaB[i] = 255 - rgbaA[i];
      rgbaB[i + 1] = 255 - rgbaA[i + 1];
      rgbaB[i + 2] = 255 - rgbaA[i + 2];
      rgbaB[i + 3] = 255;
    }
    const hashB = computeDHashFromRgba(rgbaB, w, h);
    assert.equal(hammingDistanceHex64(hashA, hashB), 64);
  });
});

describe('Passphrase KDF (Argon2id)', () => {
  it('derives deterministic 32-byte key from passphrase + salt and rejects short passphrases', async () => {
    const salt = generateKdfSalt();
    const params = { algorithm: 'argon2id' as const, m: 4096, t: 1, p: 1, dkLen: 32 };
    const k1 = await deriveKeyFromPassphrase('strong-vault-pass', salt, params);
    const k2 = await deriveKeyFromPassphrase('strong-vault-pass', salt, params);
    const k3 = await deriveKeyFromPassphrase('different-vault-pass', salt, params);
    assert.equal(k1.length, 32);
    assert.deepEqual(k1, k2);
    assert.notDeepEqual(k1, k3);

    await assert.rejects(() => deriveKeyFromPassphrase('short', salt, params));
  });
});

describe('CSPRNG registration (Hermes / RN compatibility)', () => {
  it('uses registered native CSPRNG for getRandomBytes', () => {
    try {
      registerCsprng((arr) => {
        for (let i = 0; i < arr.length; i++) arr[i] = (i + 7) & 0xff;
        return arr;
      });
      const out = getRandomBytes(4);
      assert.deepEqual(out, new Uint8Array([7, 8, 9, 10]));
    } finally {
      registerCsprng(null);
    }
  });
});
