import crypto from 'node:crypto';
import * as OTPAuth from 'otpauth';

// Ephemeral in-memory fallback secret when SESSION_SECRET env var is absent
const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

function getSigningKey(): string {
  return process.env.SESSION_SECRET?.trim() || EPHEMERAL_SIGNING_KEY;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashPasscodeScrypt(passcode: string, saltHex?: string): {
  hash: string;
  salt: string;
} {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return {hash: derived, salt};
}

export function verifyPasscodeScrypt(
  passcode: string,
  expectedHashHex: string,
  saltHex: string
): boolean {
  const derived = crypto.scryptSync(passcode, saltHex, 64);
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function signPayloadHmac(payload: Record<string, unknown>): string {
  const canonical = JSON.stringify(payload);
  return crypto
    .createHmac('sha256', getSigningKey())
    .update(canonical, 'utf8')
    .digest('hex');
}

export interface AdminTokenClaims {
  sub: 'SUPER_ADMIN';
  mfaVerified: boolean;
  exp: number;
  iat: number;
}

export function issueAdminSessionToken(mfaVerified: boolean, ttlSeconds = 3600): string {
  const now = Math.floor(Date.now() / 1000);
  const claims: AdminTokenClaims = {
    sub: 'SUPER_ADMIN',
    mfaVerified,
    iat: now,
    exp: now + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded, 'utf8')
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAdminSessionToken(token: string): AdminTokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(encoded, 'utf8')
    .digest('base64url');

  if (!timingSafeEqualStrings(sig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as AdminTokenClaims;
    if (parsed.sub !== 'SUPER_ADMIN') return null;
    if (typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function generateTotpSetup(accountLabel = 'SuperAdmin'): {
  secretBase32: string;
  otpauthUri: string;
} {
  const secret = new OTPAuth.Secret({size: 20});
  const totp = new OTPAuth.TOTP({
    issuer: 'MERCEARIA POS',
    label: accountLabel,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret,
  });
  return {
    secretBase32: secret.base32,
    otpauthUri: totp.toString(),
  };
}

export function verifyTotpCode(secretBase32: string, code: string): boolean {
  const clean = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  try {
    const totp = new OTPAuth.TOTP({
      issuer: 'MERCEARIA POS',
      label: 'SuperAdmin',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    });
    const delta = totp.validate({token: clean, window: 1});
    return delta !== null;
  } catch {
    return false;
  }
}
