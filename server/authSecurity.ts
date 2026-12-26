/**
 * Pure server-side security, cryptography, cookie, CSRF, brute-force lockout,
 * and OTP validation helpers for Username/Password + Admin-Approved Email OTP authentication.
 * Zero external runtime dependencies — uses only Node.js built-in `node:crypto`.
 */

import crypto from "node:crypto";

export const SESSION_COOKIE_NAME = "mr_session";
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 32;
export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const LOCKOUT_THRESHOLD = 5;
export const LOCKOUT_BASE_SECONDS = 5 * 60; // 5 minutes
export const LOCKOUT_MAX_SECONDS = 60 * 60; // 1 hour
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15-minute failure window

export interface ScryptHashResult {
  salt: string;
  hash: string;
}

export interface LockoutRecord {
  failures: number;
  lockoutLevel: number;
  lastFailureAtMs: number;
  lockedUntilMs: number;
}

export function normalizeUsername(raw: string | undefined): string {
  if (!raw || typeof raw !== "string") return "";
  return raw.trim().toLowerCase();
}

export const USERNAME_REGEX = /^[a-z0-9_.-]{3,32}$/;

export function isValidUsername(username: string): boolean {
  return USERNAME_REGEX.test(username);
}

export function isValidEmail(email: string | undefined): boolean {
  if (!email || typeof email !== "string") return false;
  const clean = email.trim().toLowerCase();
  return clean.length >= 5 && clean.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean);
}

export function hashPassword(plain: string): ScryptHashResult {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(plain, salt, 64, { N: 16384, r: 8, p: 1 });
  return { salt, hash: derived.toString("hex") };
}

export function verifyPassword(
  candidate: string,
  salt: string,
  expectedHashHex: string
): boolean {
  if (!candidate || !salt || !expectedHashHex) return false;
  try {
    const derived = crypto.scryptSync(candidate, salt, 64, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(expectedHashHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

// Aliases for backward compatibility
export const hashPasscode = hashPassword;
export const verifyPasscodeHash = verifyPassword;

export function sha256Buffer(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function generateOtpCode(): string {
  const n = crypto.randomInt(100000, 1000000);
  return String(n);
}

export function hashOtp(code: string): string {
  return sha256Hex(code.trim());
}

export function verifyOtp(candidate: string, expectedHashHex: string): boolean {
  const clean = candidate.trim();
  if (clean.length !== OTP_LENGTH) return false;
  const candidateHash = hashOtp(clean);
  return constantTimeHexEqual(candidateHash, expectedHashHex);
}

export function constantTimeHexEqual(hexA: string, hexB: string): boolean {
  if (!hexA || !hexB || hexA.length !== hexB.length) return false;
  try {
    const a = Buffer.from(hexA, "hex");
    const b = Buffer.from(hexB, "hex");
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function hashIdentifier(input: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(input, "utf8").digest("hex").slice(0, 48);
}

export function signSessionId(sid: string, secret: string): string {
  const sig = crypto.createHmac("sha256", secret).update(sid, "utf8").digest("base64url");
  return `${sid}.${sig}`;
}

export function verifySignedSessionCookie(raw: string | undefined, secret: string): string | null {
  if (!raw || typeof raw !== "string") return null;
  const dotIdx = raw.indexOf(".");
  if (dotIdx <= 0 || dotIdx === raw.length - 1) return null;
  const sid = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  if (!/^[a-f0-9]{64}$/.test(sid)) return null;
  const expected = crypto.createHmac("sha256", secret).update(sid, "utf8").digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return null;
  return crypto.timingSafeEqual(a, b) ? sid : null;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header || typeof header !== "string") return out;
  const parts = header.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function createEmptyLockout(): LockoutRecord {
  return {
    failures: 0,
    lockoutLevel: 0,
    lastFailureAtMs: 0,
    lockedUntilMs: 0,
  };
}

export function getLockoutRetryAfterSeconds(
  record: LockoutRecord | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!record || !Number.isFinite(record.lockedUntilMs)) return 0;
  const remainingMs = record.lockedUntilMs - nowMs;
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

export function recordFailedAttempt(
  prev: LockoutRecord | null | undefined,
  nowMs: number = Date.now()
): LockoutRecord {
  const base = prev ? { ...prev } : createEmptyLockout();
  if (base.lockedUntilMs <= nowMs && nowMs - base.lastFailureAtMs > LOCKOUT_WINDOW_MS) {
    base.failures = 0;
    if (nowMs - base.lastFailureAtMs > 2 * LOCKOUT_MAX_SECONDS * 1000) {
      base.lockoutLevel = 0;
    }
  }
  base.failures += 1;
  base.lastFailureAtMs = nowMs;

  if (base.failures >= LOCKOUT_THRESHOLD) {
    const multiplier = Math.pow(2, Math.min(base.lockoutLevel, 4));
    const lockoutSeconds = Math.min(LOCKOUT_BASE_SECONDS * multiplier, LOCKOUT_MAX_SECONDS);
    base.lockedUntilMs = nowMs + lockoutSeconds * 1000;
    base.lockoutLevel += 1;
    base.failures = 0;
  }
  return base;
}

export const DEFAULT_PUBLIC_SITE_URL = "https://trader-qtdq.onrender.com";

export function normalizeAppOrigin(rawAppUrl: string | undefined): string | null {
  if (!rawAppUrl || typeof rawAppUrl !== "string") return null;
  const trimmed = rawAppUrl.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "MY_APP_URL") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host.trim());
}

export function isAiStudioPreviewOrigin(rawOrigin: string | undefined): boolean {
  const normalized = normalizeAppOrigin(rawOrigin);
  if (!normalized) return false;
  try {
    const host = new URL(normalized).hostname.toLowerCase();
    return (
      /^ais-(dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i.test(host) ||
      host === "aistudio.google.com" ||
      host.endsWith(".aistudio.google.com")
    );
  } catch {
    return false;
  }
}

/**
 * Resolves the canonical public website origin for outbound email links.
 * Explicitly blocks AI Studio preview origins (ais-dev / ais-pre) and loopback
 * hosts so admin approval links always open the real production site.
 */
export function resolvePublicSiteOrigin(params?: {
  publicSiteUrl?: string;
  renderExternalUrl?: string;
  appUrl?: string;
}): string {
  const candidates = [
    params?.publicSiteUrl ?? process.env.PUBLIC_SITE_URL,
    params?.renderExternalUrl ?? process.env.RENDER_EXTERNAL_URL,
    params?.appUrl ?? process.env.APP_URL,
  ];
  for (const raw of candidates) {
    const origin = normalizeAppOrigin(raw);
    if (!origin) continue;
    if (isAiStudioPreviewOrigin(origin)) continue;
    try {
      if (isLoopbackHost(new URL(origin).host)) continue;
    } catch {
      continue;
    }
    return origin;
  }
  return DEFAULT_PUBLIC_SITE_URL;
}

export function isAllowedRequestOrigin(params: {
  originHeader: string | undefined;
  appUrl?: string;
  publicSiteUrl?: string;
  renderExternalUrl?: string;
  forwardedHost?: string;
  host?: string;
  forwardedProto?: string;
  isElectronLoopback?: boolean;
}): boolean {
  const {
    originHeader,
    appUrl,
    publicSiteUrl,
    renderExternalUrl,
    forwardedHost,
    host,
    forwardedProto,
    isElectronLoopback,
  } = params;

  if (!originHeader || typeof originHeader !== "string") {
    return false;
  }

  if (originHeader === "null") {
    return Boolean(isElectronLoopback);
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  const configuredOrigins = [
    normalizeAppOrigin(appUrl),
    normalizeAppOrigin(publicSiteUrl),
    normalizeAppOrigin(renderExternalUrl),
  ].filter((o): o is string => Boolean(o));

  if (configuredOrigins.includes(parsedOrigin.origin)) {
    return true;
  }

  const effHost = (forwardedHost?.split(",")[0]?.trim() || host?.trim() || "").toLowerCase();
  if (effHost && parsedOrigin.host.toLowerCase() === effHost) {
    const effProto = (forwardedProto?.split(",")[0]?.trim() || "").toLowerCase();
    if (!effProto || parsedOrigin.protocol === `${effProto}:` || parsedOrigin.protocol === "https:") {
      return true;
    }
  }

  if (configuredOrigins.length === 0 && isLoopbackHost(parsedOrigin.host) && isLoopbackHost(effHost)) {
    return true;
  }

  return false;
}

export interface CookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: "none" | "lax";
  path: string;
  maxAge?: number;
}

export function buildSessionCookieOptions(isHttps: boolean, maxAgeMs?: number): CookieOptions {
  const opts: CookieOptions = {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? "none" : "lax",
    path: "/",
  };
  if (typeof maxAgeMs === "number") {
    opts.maxAge = maxAgeMs;
  }
  return opts;
}

export function getAdminApprovalPassword(): string {
  return (
    process.env.APP_ADMIN_APPROVAL_PASS?.trim() ||
    process.env.APP_ADMIN_SECOND_PASS?.trim() ||
    process.env.ADMIN_SECOND_PASSWORD?.trim() ||
    process.env.ADMIN_APPROVAL_PASS?.trim() ||
    ""
  );
}

export function verifyAdminSecondPassword(params: {
  candidate: string;
  primaryPassword?: string;
  configuredApprovalPass?: string;
}): { valid: boolean; error?: string } {
  const candidate = (params.candidate || "").trim();
  const configured = (params.configuredApprovalPass || getAdminApprovalPassword()).trim();

  if (!candidate) {
    return { valid: false, error: "رمز دوم مدیر وارد نشده است. (Please enter the Admin Second Password.)" };
  }
  if (!configured) {
    return {
      valid: false,
      error: "رمز دوم تایید در متغیرهای محیطی سرور (APP_ADMIN_APPROVAL_PASS) تنظیم نشده است.",
    };
  }

  const primary = (params.primaryPassword || process.env.APP_ADMIN_PASS || "").trim();
  if (primary && candidate === primary) {
    return {
      valid: false,
      error: "رمز دوم تایید مدیر باید متفاوت از رمز اول ورود باشد. (Second password must differ from the primary password.)",
    };
  }

  const candBuf = Buffer.from(candidate, "utf8");
  const confBuf = Buffer.from(configured, "utf8");
  if (candBuf.length !== confBuf.length) {
    return { valid: false, error: "رمز دوم مدیر نادرست است. (Incorrect Admin Second Password.)" };
  }

  const matches = crypto.timingSafeEqual(candBuf, confBuf);
  if (!matches) {
    return { valid: false, error: "رمز دوم مدیر نادرست است. (Incorrect Admin Second Password.)" };
  }

  return { valid: true };
}
