/**
 * Client-side crypto for cloud sync. The sync code never leaves the device:
 * the relay sees only a hash of it (the room id) and AES-GCM ciphertext.
 */

import { codeFromSyncLink } from './syncLink';

// Unambiguous alphabet (no 0/O, 1/I/L).
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
// 16 chars × log2(31) ≈ 79 bits — enough that rooms can't be guessed.
export const SYNC_CODE_LENGTH = 16;

const encoder = new TextEncoder();

export const generateSyncCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(SYNC_CODE_LENGTH));
  // 256 % 31 bias is ~0.4% per char; irrelevant at this entropy.
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
};

/** Accepts a typed code (any case, with or without dashes) or a pasted sync link. */
export const normalizeSyncCode = (input: string) => {
  const fromLink = codeFromSyncLink(input);
  // Never grind some other pasted URL down into a plausible-looking fake code.
  if (!fromLink && input.includes('://')) return '';
  return (fromLink ?? input).toUpperCase().replace(/[^23456789A-HJ-KMNP-Z]/g, '').slice(0, SYNC_CODE_LENGTH);
};

export const formatSyncCode = (code: string) => code.match(/.{1,4}/g)?.join('-') ?? code;

export const hasSecureCrypto = () => typeof crypto !== 'undefined' && !!crypto.subtle;

export interface SyncKeys {
  roomId: string;
  /** Proves knowledge of the code to the relay, so knowing only the room id can't write. */
  authToken: string;
  key: CryptoKey;
}

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');

export const deriveSyncKeys = async (code: string): Promise<SyncKeys> => {
  const roomId = toHex(await crypto.subtle.digest('SHA-256', encoder.encode(`notecal-sync-room-v1:${code}`)));

  const material = await crypto.subtle.importKey('raw', encoder.encode(code), 'HKDF', false, ['deriveKey', 'deriveBits']);
  const hkdf = (info: string) => ({
    name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('notecal-sync-v1'), info: encoder.encode(info),
  });
  const key = await crypto.subtle.deriveKey(hkdf('aes-gcm-256'), material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const authToken = toHex(await crypto.subtle.deriveBits(hkdf('relay-auth'), material, 256));
  return { roomId, authToken, key };
};

export const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

export const base64ToBytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** Returns base64(iv ‖ ciphertext). */
export const encryptBytes = async (key: CryptoKey, plain: Uint8Array) => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain as BufferSource));
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv);
  out.set(cipher, iv.length);
  return bytesToBase64(out);
};

export const decryptBytes = async (key: CryptoKey, payload: string) => {
  const bytes = base64ToBytes(payload);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
  return new Uint8Array(plain);
};
