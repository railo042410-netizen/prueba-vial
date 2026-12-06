// Adapted "cuenta maestra -> subcuentas" security core for Vial interactivo.
// Maestro = anfitrion/profesor; subcuenta = alumno (PIN + dispositivo).
// Production is a static SPA, so this module hardens the client and the local
// Express API; it does not pretend to be server-side enforcement on Vercel.

const DEVICE_KEY = 'vialkahoot_device_id_v1';
const AUDIT_LIMIT = 2000;

export interface AuditEntry {
  id: string;
  pin: string;
  subId: string;
  action: string;
  detail: string;
  deviceId: string;
  at: number;
  hash: string;
  prevHash: string | null;
}

export function getDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_KEY);
    if (existing) return existing;
    const id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return 'unknown-device';
  }
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(new Uint8Array(digest));
}

export function newSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

// Constant-time comparison for secrets (registration codes, session hashes).
export function safeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// Key derived from PIN + device: a copied cache is useless on another device.
async function deriveCacheKey(pin: string, deviceId: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`${pin}:${deviceId}`),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode('vialkahoot-student-session-v1'),
      iterations: 120000,
      hash: 'SHA-256',
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptCache<T>(pin: string, deviceId: string, value: T): Promise<string> {
  const key = await deriveCacheKey(pin, deviceId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipher))}`;
}

export async function decryptCache<T>(pin: string, deviceId: string, text: string): Promise<T | null> {
  try {
    const [ivPart, cipherPart] = text.split('.');
    if (!ivPart || !cipherPart) return null;
    const key = await deriveCacheKey(pin, deviceId);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(ivPart) },
      key,
      base64ToBytes(cipherPart)
    );
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    return null;
  }
}

const auditKey = (pin: string) => `vialkahoot_audit_${pin}`;
const revokedKey = (pin: string) => `vialkahoot_revoked_${pin}`;

export function readAudit(pin: string): AuditEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(auditKey(pin)) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function appendAudit(
  pin: string,
  entry: { subId: string; action: string; detail?: string; deviceId?: string }
): Promise<void> {
  const list = readAudit(pin);
  const prev = list[list.length - 1];
  const at = Date.now();
  const detail = entry.detail || '';
  const deviceId = entry.deviceId || '';
  const hash = await sha256Hex(
    `${prev?.hash || ''}|${pin}|${entry.subId}|${entry.action}|${detail}|${deviceId}|${at}`
  );
  const next: AuditEntry = {
    id: crypto.randomUUID(),
    pin,
    subId: entry.subId,
    action: entry.action,
    detail,
    deviceId,
    at,
    hash,
    prevHash: prev?.hash || null,
  };
  list.push(next);
  try {
    localStorage.setItem(auditKey(pin), JSON.stringify(list.slice(-AUDIT_LIMIT)));
  } catch {
    // Keep the in-memory copy; audit is best effort in a static deployment.
  }
}

export async function verifyAuditChain(pin: string): Promise<boolean> {
  const list = readAudit(pin);
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const expected = await sha256Hex(
      `${i === 0 ? '' : list[i - 1].hash}|${e.pin}|${e.subId}|${e.action}|${e.detail}|${e.deviceId}|${e.at}`
    );
    if (e.hash !== expected || (i === 0 ? e.prevHash !== null : e.prevHash !== list[i - 1].hash)) {
      return false;
    }
  }
  return true;
}

export function readRevokedDevices(pin: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(revokedKey(pin)) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function revokeDevice(pin: string, deviceId: string): void {
  if (!deviceId) return;
  const list = readRevokedDevices(pin);
  if (!list.includes(deviceId)) list.push(deviceId);
  try {
    localStorage.setItem(revokedKey(pin), JSON.stringify(list));
  } catch {
    // ignore
  }
}
