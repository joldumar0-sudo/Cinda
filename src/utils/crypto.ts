/**
 * Cryptographic PIN hashing using Web Crypto API (PBKDF2-SHA256 + per-user random salt).
 * Never stores or compares plaintext PINs.
 */

function bufferToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

export function generateSaltHex(lengthBytes = 16): string {
  const salt = new Uint8Array(lengthBytes);
  crypto.getRandomValues(salt);
  return bufferToHex(salt.buffer);
}

export async function hashPin(pin: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(pin),
    {name: 'PBKDF2'},
    false,
    ['deriveBits']
  );

  const saltBytes = hexToBytes(saltHex);
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );

  return bufferToHex(derivedBits);
}

export async function verifyPin(
  pin: string,
  saltHex: string,
  expectedHashHex: string
): Promise<boolean> {
  const computed = await hashPin(pin, saltHex);
  if (computed.length !== expectedHashHex.length) return false;
  // Constant-time comparison
  let diff = 0;
  for (let i = 0; i < computed.length; i++) {
    diff |= computed.charCodeAt(i) ^ expectedHashHex.charCodeAt(i);
  }
  return diff === 0;
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bufferToHex(digest);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface EncryptedAesGcmPayload {
  algorithm: 'AES-256-GCM';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltHex: string;
  ivHex: string;
  ciphertextBase64: string;
}

const BACKUP_KDF_ITERATIONS = 120000;

async function deriveAesKey(password: string, saltBytes: Uint8Array, iterations: number): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    {name: 'PBKDF2'},
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    {name: 'AES-GCM', length: 256},
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptStringAesGcm(
  plaintext: string,
  password: string
): Promise<EncryptedAesGcmPayload> {
  if (!password || password.length < 4) {
    throw new Error('A palavra-passe de encriptação deve ter pelo menos 4 caracteres.');
  }
  const saltBytes = new Uint8Array(16);
  const ivBytes = new Uint8Array(12);
  crypto.getRandomValues(saltBytes);
  crypto.getRandomValues(ivBytes);

  const aesKey = await deriveAesKey(password, saltBytes, BACKUP_KDF_ITERATIONS);
  const cipherBuffer = await crypto.subtle.encrypt(
    {name: 'AES-GCM', iv: ivBytes.buffer as ArrayBuffer},
    aesKey,
    new TextEncoder().encode(plaintext)
  );

  return {
    algorithm: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iterations: BACKUP_KDF_ITERATIONS,
    saltHex: bufferToHex(saltBytes.buffer),
    ivHex: bufferToHex(ivBytes.buffer),
    ciphertextBase64: bytesToBase64(new Uint8Array(cipherBuffer)),
  };
}

export async function decryptStringAesGcm(
  payload: EncryptedAesGcmPayload,
  password: string
): Promise<string> {
  if (!password) {
    throw new Error('Introduza a palavra-passe para desencriptar o backup.');
  }
  const saltBytes = hexToBytes(payload.saltHex);
  const ivBytes = hexToBytes(payload.ivHex);
  const ciphertext = base64ToBytes(payload.ciphertextBase64);
  const aesKey = await deriveAesKey(password, saltBytes, payload.iterations || BACKUP_KDF_ITERATIONS);

  try {
    const plainBuffer = await crypto.subtle.decrypt(
      {name: 'AES-GCM', iv: ivBytes.buffer as ArrayBuffer},
      aesKey,
      ciphertext.buffer as ArrayBuffer
    );
    return new TextDecoder().decode(plainBuffer);
  } catch {
    throw new Error('Palavra-passe incorrecta ou ficheiro de backup corrompido.');
  }
}
