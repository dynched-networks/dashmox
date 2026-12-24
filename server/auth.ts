import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const SESSION_COOKIE = 'dashmox_session';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_KEY_CONTEXT = 'dashmox-session-key-v1';
const MAX_SESSIONS = 200;

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function sameDigest(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

export function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwarded = req.get('x-forwarded-proto');
  return forwarded?.split(',')[0]?.trim().toLowerCase() === 'https';
}

/**
 * One-admin authentication. The session cookie holds a random session ID and
 * an HMAC signature. The HMAC key comes from the admin password, so changing
 * the password ends every session. Sessions live in memory and end on restart.
 */
export class AuthManager {
  private readonly passwordDigest: Buffer;
  private readonly signingKey: Buffer;
  private readonly sessions = new Map<string, number>();

  constructor(password: string, private readonly ttlMs = SESSION_TTL_MS) {
    this.passwordDigest = sha256(password);
    this.signingKey = createHmac('sha256', password).update(SESSION_KEY_CONTEXT).digest();
  }

  verifyPassword(candidate: string): boolean {
    return sameDigest(sha256(candidate), this.passwordDigest);
  }

  createSession(now = Date.now()): { value: string; maxAgeMs: number } {
    this.prune(now);
    const id = randomBytes(32).toString('base64url');
    this.sessions.set(id, now + this.ttlMs);
    // Keep memory bounded if sign-ins are scripted.
    while (this.sessions.size > MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
    return { value: `${id}.${this.sign(id)}`, maxAgeMs: this.ttlMs };
  }

  isValid(value: string | undefined, now = Date.now()): boolean {
    const id = value ? this.verifiedSessionId(value) : null;
    if (!id) return false;
    const expiresAt = this.sessions.get(id);
    if (expiresAt === undefined) return false;
    if (expiresAt <= now) {
      this.sessions.delete(id);
      return false;
    }
    return true;
  }

  revoke(value: string | undefined): void {
    if (!value) return;
    const id = this.verifiedSessionId(value);
    if (id) this.sessions.delete(id);
  }

  private verifiedSessionId(value: string): string | null {
    const separator = value.indexOf('.');
    if (separator <= 0 || separator !== value.lastIndexOf('.')) return null;
    const id = value.slice(0, separator);
    const signature = value.slice(separator + 1);
    if (!id || !signature) return null;
    const expected = this.sign(id);
    if (!sameDigest(Buffer.from(signature, 'utf8'), Buffer.from(expected, 'utf8'))) return null;
    return id;
  }

  private sign(id: string): string {
    return createHmac('sha256', this.signingKey).update(id).digest('base64url');
  }

  private prune(now: number): void {
    for (const [id, expiresAt] of this.sessions) {
      if (expiresAt <= now) this.sessions.delete(id);
    }
  }
}

export function requireSession(auth: AuthManager) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    if (auth.isValid(token)) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(401).json({ error: 'Sign in required.' });
  };
}

export class LoginThrottle {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly maxFailures = 8,
    private readonly windowMs = 5 * 60 * 1000,
  ) {}

  lockedFor(key: string, now = Date.now()): number {
    const entry = this.failures.get(key);
    if (!entry) return 0;
    if (entry.resetAt <= now) {
      this.failures.delete(key);
      return 0;
    }
    return entry.count >= this.maxFailures ? entry.resetAt - now : 0;
  }

  recordFailure(key: string, now = Date.now()): void {
    if (this.failures.size > 1000) this.prune(now);
    const entry = this.failures.get(key);
    if (!entry || entry.resetAt <= now) {
      this.failures.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    entry.count += 1;
  }

  clear(key: string): void {
    this.failures.delete(key);
  }

  private prune(now: number): void {
    for (const [key, entry] of this.failures) {
      if (entry.resetAt <= now) this.failures.delete(key);
    }
    if (this.failures.size > 5000) this.failures.clear();
  }
}
