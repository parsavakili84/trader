/**
 * Express Security Gate, Username & Password Authentication,
 * Admin-Approved SMTP Email 2FA (Zero Firebase Auth, Zero Google OAuth),
 * Admin User Management Console, and Unified Cloud Sync Routes.
 */

import crypto from "node:crypto";
import type { Express, NextFunction, Request, Response } from "express";
import {
  OTP_LENGTH,
  OTP_TTL_MS,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SESSION_COOKIE_NAME,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  buildSessionCookieOptions,
  constantTimeHexEqual,
  createEmptyLockout,
  generateOtpCode,
  getLockoutRetryAfterSeconds,
  hashIdentifier,
  hashPassword,
  isAllowedRequestOrigin,
  isLoopbackHost,
  isValidEmail,
  isValidUsername,
  normalizeAppOrigin,
  normalizeUsername,
  parseCookies,
  recordFailedAttempt,
  resolvePublicSiteOrigin,
  sha256Hex,
  signSessionId,
  verifyOtp,
  verifyPassword,
  verifySignedSessionCookie,
} from "./authSecurity";
import {
  AuthAndSyncStore,
  type PublicLoginRequest,
  type PublicUserRecord,
  type StoredUserRecord,
  type UserRole,
} from "./authStore";
import {
  getSmtpStatus,
  isSmtpConfigured,
  sendAdminLoginNotice,
  sendUserOtpEmail,
  testSmtpConnection,
} from "./emailService";

export interface SessionUser {
  userId: string;
  username: string;
  email: string;
  displayName: string;
  role: UserRole;
}

export interface ServerSessionRecord {
  sid: string;
  user: SessionUser;
  createdAtMs: number;
  expiresAtMs: number;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 2000;
const GLOBAL_KEY = "__marketRadarAuthState_v2__";

interface GlobalAuthMemory {
  sessionSecret: string;
  sessions: Map<string, ServerSessionRecord>;
  approvalTokens: Map<string, { requestId: string; expiresAtMs: number }>;
}

function resolveSessionSecret(isElectronRuntime: boolean): string {
  const envSecret = process.env.SESSION_SECRET?.trim() || "";
  const isProdServer = process.env.NODE_ENV === "production" && !isElectronRuntime;
  if (isProdServer) {
    if (envSecret.length < 32) {
      throw new Error(
        "[auth] FATAL: SESSION_SECRET must be set to at least 32 random characters in production."
      );
    }
    return envSecret;
  }
  if (envSecret.length >= 16) return envSecret;
  return crypto.randomBytes(32).toString("hex");
}

function getGlobalAuthMemory(isElectronRuntime = false): GlobalAuthMemory {
  const g = globalThis as unknown as Record<string, GlobalAuthMemory | undefined>;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = {
      sessionSecret: resolveSessionSecret(isElectronRuntime),
      sessions: new Map(),
      approvalTokens: new Map(),
    };
  }
  return g[GLOBAL_KEY]!;
}

function pruneExpiredSessions(map: Map<string, ServerSessionRecord>): void {
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (v.expiresAtMs <= now) map.delete(k);
  }
  while (map.size >= MAX_SESSIONS) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

// Bound the in-memory approval-token map (it is not lockout state, but it grows
// per login request): drop expired entries first, then cap total size.
const MAX_APPROVAL_TOKENS = 500;
function pruneApprovalTokens(map: Map<string, { requestId: string; expiresAtMs: number }>): void {
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (v.expiresAtMs <= now) map.delete(k);
  }
  while (map.size >= MAX_APPROVAL_TOKENS) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

function isRequestHttps(req: Request, isElectronRuntime: boolean): boolean {
  if (isElectronRuntime) return false;
  const appOrigin = normalizeAppOrigin(process.env.APP_URL);
  if (appOrigin && appOrigin.startsWith("https://")) return true;
  if (req.secure) return true;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0]?.trim().toLowerCase();
  return proto === "https";
}

function getClientLockoutKey(req: Request, secret: string): string {
  // trust proxy is enabled on the app; req.ip now reflects the real client
  // behind Render's single reverse proxy (and is no longer spoofable via a
  // raw X-Forwarded-For first hop).
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  return `ip_${hashIdentifier(ip, secret)}`;
}

function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 1) return "***" + email.slice(at);
  const name = email.slice(0, at);
  const domain = email.slice(at);
  const first = name[0];
  const last = name[name.length - 1];
  return `${first}***${last}${domain}`;
}

const VALID_SYMBOL = /^[A-Z0-9]{3,16}$/;
const VALID_SCOPE = /^[A-Z0-9]{3,16}__[a-z0-9]{2,8}$/;
const VALID_ID = /^[a-zA-Z0-9_.-]{1,128}$/;

function sanitizeUserDocId(rawId: string): string {
  return `u_${sha256Hex(rawId).slice(0, 40)}`;
}

function sanitizeJsonObject(val: unknown, maxBytes: number): Record<string, unknown> | null {
  if (!val || typeof val !== "object" || Array.isArray(val)) return null;
  try {
    const encoded = JSON.stringify(val);
    if (encoded.length > maxBytes) return null;
    return JSON.parse(encoded) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface AuthAuditEventInput {
  actor: string;
  category: "users" | "auth" | "email" | "security";
  action: string;
  target: string;
  summary: string;
}

export interface AuthMiddlewareBundle {
  requireFullAuth: (req: Request, res: Response, next: NextFunction) => void;
  requireAdmin: (req: Request, res: Response, next: NextFunction) => void;
  requireCsrfOrigin: (req: Request, res: Response, next: NextFunction) => void;
  /** The backing store (single firebase-admin app + local fallback) — shared with ML routes. */
  store: AuthAndSyncStore;
  listActiveSessions: () => Promise<ServerSessionRecord[]>;
  revokeSession: (sid: string) => Promise<void>;
  revokeOtherSessions: (keepSid: string) => Promise<number>;
  revokeUserSessions: (userId: string) => Promise<number>;
  setAuditHook: (fn: (evt: AuthAuditEventInput) => void) => void;
}

export function registerAuthAndSyncRoutes(
  app: Express,
  opts: { isElectronRuntime: boolean; store?: AuthAndSyncStore }
): AuthMiddlewareBundle {
  const mem = getGlobalAuthMemory(opts.isElectronRuntime);
  const store = opts.store ?? new AuthAndSyncStore();
  let auditHook: ((evt: AuthAuditEventInput) => void) | null = null;
  const emitAudit = (evt: AuthAuditEventInput) => {
    try {
      auditHook?.(evt);
    } catch {
      // ignore audit hook failures
    }
  };

  const resolveSession = async (req: Request): Promise<ServerSessionRecord | null> => {
    const cookies = parseCookies(req.headers.cookie);
    const rawCookie = cookies[SESSION_COOKIE_NAME];
    const sid = verifySignedSessionCookie(rawCookie, mem.sessionSecret);
    if (!sid) return null;

    let session = mem.sessions.get(sid) ?? null;
    if (!session) {
      const persisted = await store.getSession(sid);
      if (persisted) {
        session = persisted;
        pruneExpiredSessions(mem.sessions);
        mem.sessions.set(sid, session);
      }
    }
    if (!session) return null;
    if (session.expiresAtMs <= Date.now()) {
      mem.sessions.delete(sid);
      await store.deleteSession(sid).catch(() => {});
      return null;
    }
    // Dynamically check if member user was deactivated or deleted
    if (session.user.role === "member" && !session.user.userId.startsWith("master-")) {
      const dbUser = await store.getUserById(session.user.userId);
      if (!dbUser || !dbUser.active) {
        mem.sessions.delete(sid);
        await store.deleteSession(sid).catch(() => {});
        return null;
      }
    }
    return session;
  };

  const issueSessionCookie = (
    req: Request,
    res: Response,
    session: ServerSessionRecord
  ): void => {
    const isHttps = isRequestHttps(req, opts.isElectronRuntime);
    const signed = signSessionId(session.sid, mem.sessionSecret);
    res.cookie(SESSION_COOKIE_NAME, signed, buildSessionCookieOptions(isHttps, SESSION_TTL_MS));
  };

  const clearSessionCookie = (req: Request, res: Response): void => {
    const isHttps = isRequestHttps(req, opts.isElectronRuntime);
    res.clearCookie(SESSION_COOKIE_NAME, buildSessionCookieOptions(isHttps));
  };

  const requireCsrfOrigin = (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      next();
      return;
    }
    const isElectronLoopback =
      opts.isElectronRuntime && isLoopbackHost(String(req.headers.host || ""));
    const allowed = isAllowedRequestOrigin({
      originHeader: req.headers.origin,
      appUrl: process.env.APP_URL,
      publicSiteUrl: process.env.PUBLIC_SITE_URL,
      renderExternalUrl: process.env.RENDER_EXTERNAL_URL,
      forwardedHost: String(req.headers["x-forwarded-host"] || ""),
      host: String(req.headers.host || ""),
      forwardedProto: String(req.headers["x-forwarded-proto"] || ""),
      isElectronLoopback,
    });
    if (!allowed) {
      res.status(403).json({ ok: false, error: "Forbidden request origin." });
      return;
    }
    next();
  };

  const requireFullAuth = (req: Request, res: Response, next: NextFunction): void => {
    void (async () => {
      const session = await resolveSession(req);
      if (!session) {
        res.status(401).json({ ok: false, code: "AUTH_REQUIRED", error: "Authentication required." });
        return;
      }
      (req as Request & { authSession?: ServerSessionRecord }).authSession = session;
      next();
    })();
  };

  const requireAdmin = (req: Request, res: Response, next: NextFunction): void => {
    requireFullAuth(req, res, () => {
      const session = (req as Request & { authSession?: ServerSessionRecord }).authSession;
      if (!session || session.user.role !== "admin") {
        res.status(403).json({ ok: false, code: "ADMIN_REQUIRED", error: "Admin access required." });
        return;
      }
      next();
    });
  };

  const getMasterAdminConfig = async () => {
    const envUser = normalizeUsername(process.env.APP_ADMIN_USER?.trim() || "admin");
    const envPass = process.env.APP_ADMIN_PASS?.trim() || "";
    const masterConfigured = envPass.length >= PASSWORD_MIN_LENGTH;
    const claimedMaster = masterConfigured ? null : await store.getClaimedMasterAdmin();
    const needsMasterSetup = !masterConfigured && !claimedMaster;
    return {
      envUser,
      envPass,
      masterConfigured,
      claimedMaster,
      needsMasterSetup,
    };
  };

  /* --------------------------- Session & Public Auth -------------------------- */

  app.get("/api/auth/session", async (req: Request, res: Response) => {
    const [session, masterState, storageState] = await Promise.all([
      resolveSession(req),
      getMasterAdminConfig(),
      store.getStatus(),
    ]);

    const lockoutKey = getClientLockoutKey(req, mem.sessionSecret);
    const lockoutRec = await store.getLockout(lockoutKey);
    const lockoutRetryAfterSec = getLockoutRetryAfterSeconds(lockoutRec);
    const smtpStatus = getSmtpStatus();

    res.json({
      ok: true,
      authenticated: Boolean(session),
      user: session ? session.user : null,
      role: session ? session.user.role : null,
      masterConfigured: masterState.masterConfigured,
      needsMasterSetup: masterState.needsMasterSetup,
      smtpStatus,
      storageBackend: storageState.storageBackend,
      storageNotice: storageState.storageNotice,
      lockoutRetryAfterSec,
    });
  });

  // First-run Master Admin setup (ONLY if APP_ADMIN_PASS is not defined in env secrets)
  app.post("/api/auth/bootstrap-master", requireCsrfOrigin, async (req: Request, res: Response) => {
    const masterState = await getMasterAdminConfig();
    if (!masterState.needsMasterSetup) {
      res.status(409).json({ ok: false, error: "Master Admin is already configured." });
      return;
    }

    const body = req.body as { username?: unknown; password?: unknown; confirmPassword?: unknown } | null;
    const username = normalizeUsername(typeof body?.username === "string" ? body.username : "");
    const password = typeof body?.password === "string" ? body.password.trim() : "";
    const confirm = typeof body?.confirmPassword === "string" ? body.confirmPassword.trim() : "";

    if (!isValidUsername(username)) {
      res.status(400).json({ ok: false, error: "Username must be 3-32 characters (letters, numbers, underscores)." });
      return;
    }
    if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
      res.status(400).json({ ok: false, error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` });
      return;
    }
    if (password !== confirm) {
      res.status(400).json({ ok: false, error: "Passwords do not match." });
      return;
    }

    const claimed = await store.claimMasterAdminOnce(username, password);
    if (!claimed.ok) {
      res.status(409).json({ ok: false, error: claimed.error || "Could not register Master Admin." });
      return;
    }

    pruneExpiredSessions(mem.sessions);
    const sid = crypto.randomBytes(32).toString("hex");
    const now = Date.now();
    const sessionUser: SessionUser = {
      userId: "master-admin",
      username,
      email: process.env.APP_ADMIN_EMAIL?.trim() || "admin@localhost",
      displayName: "Master Administrator",
      role: "admin",
    };
    const session: ServerSessionRecord = {
      sid,
      user: sessionUser,
      createdAtMs: now,
      expiresAtMs: now + SESSION_TTL_MS,
    };
    mem.sessions.set(sid, session);
    await store.saveSession(session);
    issueSessionCookie(req, res, session);

    res.json({ ok: true, user: sessionUser });
  });

  // Stage 1: Username & Password Login
  app.post("/api/auth/login", requireCsrfOrigin, async (req: Request, res: Response) => {
    const lockoutKey = getClientLockoutKey(req, mem.sessionSecret);
    const existingLockout = await store.getLockout(lockoutKey);
    const retryAfter = getLockoutRetryAfterSeconds(existingLockout);
    if (retryAfter > 0) {
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({
        ok: false,
        code: "LOCKED_OUT",
        retryAfterSec: retryAfter,
        error: `Too many failed attempts. Try again in ${retryAfter}s.`,
      });
      return;
    }

    const masterState = await getMasterAdminConfig();
    if (masterState.needsMasterSetup) {
      res.status(409).json({
        ok: false,
        code: "NEEDS_MASTER_SETUP",
        error: "Master Admin has not been registered yet.",
      });
      return;
    }

    const body = req.body as { username?: unknown; password?: unknown } | null;
    const rawUser = typeof body?.username === "string" ? body.username : "";
    const plainPass = typeof body?.password === "string" ? body.password.trim() : "";
    const cleanUser = normalizeUsername(rawUser);

    if (!cleanUser || !plainPass) {
      res.status(400).json({ ok: false, error: "Please enter your username and password." });
      return;
    }

    let matchedRole: UserRole | null = null;
    let matchedUserId: string | null = null;
    let matchedDisplayName: string | null = null;
    let matchedEmail: string | null = null;

    // 1. Check Master Admin (never hardcode personal email addresses)
    const configuredAdminEmail =
      process.env.NOTIFY_EMAIL?.trim() || process.env.APP_ADMIN_EMAIL?.trim() || "";
    if (masterState.masterConfigured) {
      if (
        cleanUser === masterState.envUser &&
        constantTimeHexEqual(sha256Hex(plainPass), sha256Hex(masterState.envPass))
      ) {
        matchedRole = "admin";
        matchedUserId = "master-env";
        matchedDisplayName = "Master Administrator";
        matchedEmail = configuredAdminEmail || "admin@localhost";
      }
    } else if (masterState.claimedMaster) {
      if (
        cleanUser === masterState.claimedMaster.username &&
        verifyPassword(plainPass, masterState.claimedMaster.salt, masterState.claimedMaster.hash)
      ) {
        matchedRole = "admin";
        matchedUserId = "master-claimed";
        matchedDisplayName = "Master Administrator";
        matchedEmail = configuredAdminEmail || "admin@localhost";
      }
    }

    // 2. Check Database Member Users
    if (!matchedRole) {
      const dbUser = await store.getUserByUsername(cleanUser);
      if (dbUser && dbUser.active) {
        if (verifyPassword(plainPass, dbUser.salt, dbUser.hash)) {
          matchedRole = dbUser.role;
          matchedUserId = dbUser.userId;
          matchedDisplayName = dbUser.displayName;
          matchedEmail = dbUser.email;
        }
      }
    }

    if (!matchedRole || !matchedUserId) {
      const nextLock = recordFailedAttempt(existingLockout);
      await store.saveLockout(lockoutKey, nextLock);
      const nextRetry = getLockoutRetryAfterSeconds(nextLock);
      if (nextRetry > 0) {
        res.setHeader("Retry-After", String(nextRetry));
        res.status(429).json({
          ok: false,
          code: "LOCKED_OUT",
          retryAfterSec: nextRetry,
          error: `Too many failed attempts. Access locked for ${nextRetry}s.`,
        });
        return;
      }
      const remaining = Math.max(0, 5 - nextLock.failures);
      res.status(401).json({
        ok: false,
        code: "INVALID_CREDENTIALS",
        remainingAttempts: remaining,
        error: "Invalid username or password.",
      });
      return;
    }

    // Clear password failure lockout counter upon valid credentials
    await store.clearLockout(lockoutKey);

    // Admin signs in directly with primary password (no second password required)
    if (matchedRole === "admin") {
      pruneExpiredSessions(mem.sessions);
      const sid = crypto.randomBytes(32).toString("hex");
      const now = Date.now();
      const sessionUser: SessionUser = {
        userId: matchedUserId,
        username: cleanUser,
        email: matchedEmail || "admin@localhost",
        displayName: matchedDisplayName || cleanUser,
        role: "admin",
      };
      const session: ServerSessionRecord = {
        sid,
        user: sessionUser,
        createdAtMs: now,
        expiresAtMs: now + SESSION_TTL_MS,
      };
      mem.sessions.set(sid, session);
      await store.saveSession(session);
      issueSessionCookie(req, res, session);

      res.json({
        ok: true,
        stage: "authenticated",
        user: sessionUser,
      });
      return;
    }

    if (!matchedEmail) {
      res.status(503).json({
        ok: false,
        code: "ADMIN_EMAIL_UNCONFIGURED",
        error: "User email is missing for verification.",
      });
      return;
    }

    // Members require Admin Panel approval + SMTP Email OTP
    if (!isSmtpConfigured()) {
      res.status(503).json({
        ok: false,
        code: "SMTP_UNCONFIGURED",
        error: "SMTP email server is not configured yet. Please configure SMTP secrets in server environment.",
      });
      return;
    }

    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const userAgent = String(req.headers["user-agent"] || "unknown");

    const loginReq = await store.createLoginRequest({
      userId: matchedUserId,
      username: cleanUser,
      email: matchedEmail,
      role: matchedRole,
      ip,
      userAgent,
    });

    // Send email alert to Administrator pointing directly to the real production site's Admin Panel
    const publicSiteOrigin = resolvePublicSiteOrigin({
      publicSiteUrl: process.env.PUBLIC_SITE_URL,
      renderExternalUrl: process.env.RENDER_EXTERNAL_URL,
      appUrl: process.env.APP_URL,
    });
    const approveUrl = `${publicSiteOrigin}/?adminPanel=approvals&requestId=${encodeURIComponent(loginReq.requestId)}`;

    void sendAdminLoginNotice({
      username: cleanUser,
      email: matchedEmail,
      ip,
      userAgent,
      requestId: loginReq.requestId,
      approveUrl,
    }).catch(() => {});

    res.json({
      ok: true,
      stage: "approval_pending",
      requestId: loginReq.requestId,
      username: cleanUser,
      isAdminLogin: false,
      emailMasked: maskEmail(matchedEmail),
      message: "مشخصات مرحله اول تایید شد. در انتظار تایید مدیر در پنل مدیریت برای ارسال کد یکبارمصرف.",
    });
  });

  // Poll login request status (while user waits for Admin approval)
  app.get("/api/auth/login-status/:requestId", async (req: Request, res: Response) => {
    const requestId = String(req.params.requestId || "");
    const loginReq = await store.getLoginRequest(requestId);
    if (!loginReq) {
      res.status(404).json({ ok: false, error: "Login request expired or not found." });
      return;
    }

    res.json({
      ok: true,
      requestId: loginReq.requestId,
      approved: loginReq.approved,
      rejected: loginReq.rejected,
      completed: loginReq.completed,
      emailMasked: maskEmail(loginReq.email),
      otpExpiresAtMs: loginReq.otpExpiresAtMs,
    });
  });

  // Stage 2: Submit 6-digit OTP Code (persisted attempt counter + IP lockout enforcement)
  app.post("/api/auth/verify-otp", requireCsrfOrigin, async (req: Request, res: Response) => {
    const otpLockKey = `otp_${getClientLockoutKey(req, mem.sessionSecret)}`;
    const existingOtpLock = await store.getLockout(otpLockKey);
    const otpRetryAfter = getLockoutRetryAfterSeconds(existingOtpLock);
    if (otpRetryAfter > 0) {
      res.setHeader("Retry-After", String(otpRetryAfter));
      res.status(429).json({
        ok: false,
        code: "LOCKED_OUT",
        retryAfterSec: otpRetryAfter,
        error: `Too many invalid verification attempts. Try again in ${otpRetryAfter}s.`,
      });
      return;
    }

    const body = req.body as { requestId?: unknown; otpCode?: unknown } | null;
    const requestId = String(body?.requestId || "");
    const otpCode = String(body?.otpCode || "").trim();

    if (!requestId || otpCode.length !== OTP_LENGTH) {
      res.status(400).json({ ok: false, error: "Please enter a valid 6-digit verification code." });
      return;
    }

    const loginReq = await store.getLoginRequest(requestId);
    if (!loginReq || loginReq.completed) {
      res.status(400).json({ ok: false, error: "Login request has already completed or expired." });
      return;
    }
    if (loginReq.rejected) {
      res.status(403).json({ ok: false, error: "This login request was declined or locked out." });
      return;
    }
    if (!loginReq.approved || !loginReq.otpHash || !loginReq.otpExpiresAtMs) {
      res.status(400).json({ ok: false, error: "This login request has not been approved yet." });
      return;
    }
    if (Date.now() > loginReq.otpExpiresAtMs) {
      res.status(400).json({ ok: false, code: "OTP_EXPIRED", error: "The verification code has expired." });
      return;
    }

    const valid = verifyOtp(otpCode, loginReq.otpHash);
    if (!valid) {
      // Persist EVERY failed OTP attempt durably in store and lock out after 5 attempts
      const attempts = await store.incrementOtpAttempts(requestId, 5);
      const nextLock = recordFailedAttempt(existingOtpLock);
      await store.saveLockout(otpLockKey, nextLock);
      if (attempts >= 5) {
        res.status(403).json({ ok: false, code: "TOO_MANY_FAILED_CODES", error: "Too many invalid code attempts. Request cancelled." });
        return;
      }
      res.status(401).json({
        ok: false,
        code: "INVALID_OTP",
        remainingAttempts: Math.max(0, 5 - attempts),
        error: "Incorrect 6-digit verification code.",
      });
      return;
    }

    await store.clearLockout(otpLockKey);
    // Complete the login request
    await store.completeLoginRequest(requestId);
    await store.recordUserLogin(loginReq.userId);

    const user = await store.getUserById(loginReq.userId);
    const sessionUser: SessionUser = {
      userId: loginReq.userId,
      username: loginReq.username,
      email: loginReq.email,
      displayName: user?.displayName || loginReq.username,
      role: loginReq.role,
    };

    pruneExpiredSessions(mem.sessions);
    const sid = crypto.randomBytes(32).toString("hex");
    const now = Date.now();
    const session: ServerSessionRecord = {
      sid,
      user: sessionUser,
      createdAtMs: now,
      expiresAtMs: now + SESSION_TTL_MS,
    };
    mem.sessions.set(sid, session);
    await store.saveSession(session);
    issueSessionCookie(req, res, session);

    res.json({ ok: true, stage: "authenticated", user: sessionUser });
  });

  // Redirect legacy email approval links directly to the Admin Panel
  const redirectToAdminApprovals = (req: Request, res: Response, rawRequestId: string) => {
    const safeRequestId = /^[a-zA-Z0-9_-]{4,120}$/.test(rawRequestId) ? rawRequestId : "";
    const publicSiteOrigin = resolvePublicSiteOrigin({
      publicSiteUrl: process.env.PUBLIC_SITE_URL,
      renderExternalUrl: process.env.RENDER_EXTERNAL_URL,
      appUrl: process.env.APP_URL,
    });
    const target = safeRequestId
      ? `${publicSiteOrigin}/?adminPanel=approvals&requestId=${encodeURIComponent(safeRequestId)}`
      : `${publicSiteOrigin}/?adminPanel=approvals`;
    res.redirect(302, target);
  };

  app.get("/api/auth/approve-magic/:requestId/:token", (req: Request, res: Response) => {
    redirectToAdminApprovals(req, res, String(req.params.requestId || ""));
  });

  app.get("/approve", (req: Request, res: Response) => {
    redirectToAdminApprovals(req, res, String(req.query.requestId || ""));
  });

  // Legacy second-password approval endpoint removed — approvals now happen directly in the authenticated Admin Panel
  app.post("/api/auth/approve-with-second-password", requireCsrfOrigin, (_req: Request, res: Response) => {
    res.status(410).json({
      ok: false,
      error: "تایید با رمز دوم حذف شده است. لطفاً وارد پنل ادمین شده و درخواست را مستقیماً تایید کنید.",
    });
  });

  app.post("/api/auth/logout", requireCsrfOrigin, async (req: Request, res: Response) => {
    const cookies = parseCookies(req.headers.cookie);
    const sid = verifySignedSessionCookie(cookies[SESSION_COOKIE_NAME], mem.sessionSecret);
    if (sid) {
      mem.sessions.delete(sid);
      await store.deleteSession(sid).catch(() => {});
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  /* --------------------------- Admin Console Routes -------------------------- */

  app.get("/api/admin/users", requireAdmin, async (_req: Request, res: Response) => {
    const [users, status, smtp] = await Promise.all([
      store.listUsers(),
      store.getStatus(),
      getSmtpStatus(),
    ]);
    res.json({
      ok: true,
      users,
      storageBackend: status.storageBackend,
      storageNotice: status.storageNotice,
      smtpStatus: smtp,
    });
  });

  app.post("/api/admin/users", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const session = (req as Request & { authSession?: ServerSessionRecord }).authSession!;
    const body = req.body as {
      username?: unknown;
      email?: unknown;
      displayName?: unknown;
      password?: unknown;
      role?: unknown;
    } | null;

    const username = normalizeUsername(typeof body?.username === "string" ? body.username : "");
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const displayName = typeof body?.displayName === "string" ? body.displayName.trim() : username;
    const plainPassword = typeof body?.password === "string" ? body.password.trim() : "";
    const role: UserRole = body?.role === "admin" ? "admin" : "member";

    if (!isValidUsername(username)) {
      res.status(400).json({ ok: false, error: "Username must be 3-32 characters (letters, numbers, underscores)." });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(400).json({ ok: false, error: "Please enter a valid email address." });
      return;
    }
    if (plainPassword.length < PASSWORD_MIN_LENGTH || plainPassword.length > PASSWORD_MAX_LENGTH) {
      res.status(400).json({ ok: false, error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` });
      return;
    }

    try {
      const created = await store.createUser({
        username,
        email,
        displayName,
        plainPassword,
        role,
        createdBy: session.user.username,
      });
      emitAudit({
        actor: session.user.username,
        category: "users",
        action: "create_user",
        target: created.username,
        summary: `Created ${created.role} account ${created.username} (${created.email})`,
      });
      res.status(201).json({ ok: true, user: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not create user.";
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.patch("/api/admin/users/:userId", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const session = (req as Request & { authSession?: ServerSessionRecord }).authSession!;
    const userId = String(req.params.userId || "");
    const body = req.body as {
      active?: unknown;
      displayName?: unknown;
      email?: unknown;
      role?: unknown;
      newPassword?: unknown;
    } | null;

    const patch: {
      active?: boolean;
      displayName?: string;
      email?: string;
      role?: UserRole;
      newPlainPassword?: string;
    } = {};
    if (typeof body?.active === "boolean") patch.active = body.active;
    if (body?.role === "admin" || body?.role === "member") patch.role = body.role;
    if (typeof body?.displayName === "string") patch.displayName = body.displayName;
    if (typeof body?.email === "string" && isValidEmail(body.email)) patch.email = body.email;
    if (typeof body?.newPassword === "string" && body.newPassword.trim().length >= PASSWORD_MIN_LENGTH) {
      patch.newPlainPassword = body.newPassword.trim();
    }

    const updated = await store.updateUser(userId, patch);
    if (!updated) {
      res.status(404).json({ ok: false, error: "User not found." });
      return;
    }

    // If deactivated, terminate active sessions immediately in RAM and durable store
    if (patch.active === false) {
      for (const [sid, s] of mem.sessions.entries()) {
        if (s.user.userId === userId) mem.sessions.delete(sid);
      }
      await store.deleteUserSessions(userId).catch(() => {});
    }

    emitAudit({
      actor: session.user.username,
      category: "users",
      action: "update_user",
      target: updated.username,
      summary: `Updated user ${updated.username} (active=${updated.active}, role=${updated.role}${patch.newPlainPassword ? ", password reset" : ""})`,
    });

    res.json({ ok: true, user: updated });
  });

  app.delete("/api/admin/users/:userId", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const session = (req as Request & { authSession?: ServerSessionRecord }).authSession!;
    const userId = String(req.params.userId || "");
    const deleted = await store.deleteUser(userId);
    if (!deleted) {
      res.status(404).json({ ok: false, error: "User not found." });
      return;
    }
    for (const [sid, s] of mem.sessions.entries()) {
      if (s.user.userId === userId) mem.sessions.delete(sid);
    }
    await store.deleteUserSessions(userId).catch(() => {});
    emitAudit({
      actor: session.user.username,
      category: "users",
      action: "delete_user",
      target: userId,
      summary: `Deleted user account ${userId} and revoked active sessions`,
    });
    res.json({ ok: true });
  });

  app.get("/api/admin/pending-logins", requireAdmin, async (_req: Request, res: Response) => {
    const requests = await store.listPendingLoginRequests();
    res.json({ ok: true, requests });
  });

  app.post("/api/admin/pending-logins/:requestId/approve", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const session = (req as Request & { authSession?: ServerSessionRecord }).authSession!;
    const requestId = String(req.params.requestId || "");
    const loginReq = await store.getLoginRequest(requestId);
    if (!loginReq) {
      res.status(404).json({ ok: false, error: "Login request not found." });
      return;
    }

    const otpCode = generateOtpCode();
    const approved = await store.approveLoginRequest(requestId, otpCode, OTP_TTL_MS);
    if (!approved) {
      res.status(400).json({ ok: false, error: "Could not approve request." });
      return;
    }

    const emailRes = await sendUserOtpEmail({
      toEmail: loginReq.email,
      username: loginReq.username,
      otpCode,
      expiresMinutes: 10,
    });

    emitAudit({
      actor: session.user.username,
      category: "auth",
      action: "approve_login",
      target: loginReq.username,
      summary: `Approved member login for ${loginReq.username} (OTP sent=${emailRes.ok})`,
    });

    res.json({
      ok: true,
      requestId,
      otpDispatched: emailRes.ok,
      emailError: emailRes.error,
    });
  });

  app.post("/api/admin/pending-logins/:requestId/reject", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const session = (req as Request & { authSession?: ServerSessionRecord }).authSession!;
    const requestId = String(req.params.requestId || "");
    await store.rejectLoginRequest(requestId);
    emitAudit({
      actor: session.user.username,
      category: "auth",
      action: "reject_login",
      target: requestId,
      summary: `Rejected pending login request ${requestId}`,
    });
    res.json({ ok: true });
  });

  app.post("/api/admin/smtp-test", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const session = (req as Request & { authSession?: ServerSessionRecord }).authSession!;
    const body = req.body as { testEmail?: unknown } | null;
    const testEmail = typeof body?.testEmail === "string" ? body.testEmail.trim() : undefined;
    const result = await testSmtpConnection(testEmail);
    emitAudit({
      actor: session.user.username,
      category: "email",
      action: "smtp_test",
      target: testEmail || "default",
      summary: `SMTP test ${result.ok ? "succeeded" : `failed (${result.error || "error"})`}`,
    });
    res.json(result);
  });

  /* ------------------- Unified Cloud Sync Routes (Keyed by userId) ------------------- */

  const getSyncUserId = (req: Request): string => {
    const session = (req as Request & { authSession?: ServerSessionRecord }).authSession!;
    return sanitizeUserDocId(session.user.userId);
  };

  app.get("/api/sync/bootstrap", requireFullAuth, async (req: Request, res: Response) => {
    const userId = getSyncUserId(req);
    const [preferences, audioPreferences, journalDocs, paperDocs, status] = await Promise.all([
      store.getUserSubDoc(userId, "settings", "preferences"),
      store.getUserSubDoc(userId, "settings", "audioPreferences"),
      store.listUserSubCollection(userId, "journalEntries"),
      store.listUserSubCollection(userId, "paperTrades"),
      store.getStatus(),
    ]);

    res.json({
      ok: true,
      preferences,
      audioPreferences,
      journalEntries: journalDocs.map((d) => ({ ...d.data, id: String(d.data.entryId ?? d.id) })),
      paperTrades: paperDocs.map((d) => ({ ...d.data, id: String(d.data.tradeId ?? d.id) })),
      storageBackend: status.storageBackend,
    });
  });

  app.put("/api/sync/preferences", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const safe = sanitizeJsonObject(req.body, 16_000);
    if (!safe) {
      res.status(400).json({ ok: false, error: "Invalid preferences payload." });
      return;
    }
    await store.setUserSubDoc(getSyncUserId(req), "settings", "preferences", safe);
    res.json({ ok: true });
  });

  app.put("/api/sync/audio-preferences", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const safe = sanitizeJsonObject(req.body, 8_000);
    if (!safe) {
      res.status(400).json({ ok: false, error: "Invalid audio preferences payload." });
      return;
    }
    await store.setUserSubDoc(getSyncUserId(req), "settings", "audioPreferences", safe);
    res.json({ ok: true });
  });

  app.get("/api/sync/chart-drawings/:scopeKey", requireFullAuth, async (req: Request, res: Response) => {
    const scopeKey = String(req.params.scopeKey || "");
    if (!VALID_SCOPE.test(scopeKey)) {
      res.status(400).json({ ok: false, error: "Invalid scope key." });
      return;
    }
    const doc = await store.getUserSubDoc(getSyncUserId(req), "chartDrawings", scopeKey);
    res.json({ ok: true, drawings: Array.isArray(doc?.drawings) ? doc.drawings : null });
  });

  app.put("/api/sync/chart-drawings/:scopeKey", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const scopeKey = String(req.params.scopeKey || "");
    if (!VALID_SCOPE.test(scopeKey)) {
      res.status(400).json({ ok: false, error: "Invalid scope key." });
      return;
    }
    const safe = sanitizeJsonObject(req.body, 32_000);
    if (!safe || !Array.isArray(safe.drawings)) {
      res.status(400).json({ ok: false, error: "Invalid drawings payload." });
      return;
    }
    await store.setUserSubDoc(getSyncUserId(req), "chartDrawings", scopeKey, {
      scopeKey,
      drawings: safe.drawings.slice(0, 60),
    });
    res.json({ ok: true });
  });

  app.post("/api/sync/journal-entries", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const entries = (req.body as { entries?: unknown })?.entries;
    if (!Array.isArray(entries)) {
      res.status(400).json({ ok: false, error: "Expected entries array." });
      return;
    }
    const userId = getSyncUserId(req);
    let written = 0;
    for (const raw of entries.slice(0, 25)) {
      const safe = sanitizeJsonObject(raw, 4_000);
      if (!safe) continue;
      const entryId = String(safe.entryId ?? safe.id ?? "")
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .slice(0, 128);
      if (!entryId) continue;
      await store.setUserSubDoc(userId, "journalEntries", entryId, { ...safe, entryId });
      written += 1;
    }
    res.json({ ok: true, written });
  });

  app.post("/api/sync/paper-trades", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const trades = (req.body as { trades?: unknown })?.trades;
    if (!Array.isArray(trades)) {
      res.status(400).json({ ok: false, error: "Expected trades array." });
      return;
    }
    const userId = getSyncUserId(req);
    let written = 0;
    for (const raw of trades.slice(0, 30)) {
      const safe = sanitizeJsonObject(raw, 4_000);
      if (!safe) continue;
      const tradeId = String(safe.tradeId ?? safe.id ?? "")
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .slice(0, 128);
      if (!tradeId) continue;
      await store.setUserSubDoc(userId, "paperTrades", tradeId, { ...safe, tradeId });
      written += 1;
    }
    res.json({ ok: true, written });
  });

  app.post("/api/sync/paper-trades/delete", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const tradeIds = (req.body as { tradeIds?: unknown })?.tradeIds;
    if (!Array.isArray(tradeIds)) {
      res.status(400).json({ ok: false, error: "Expected tradeIds array." });
      return;
    }
    const userId = getSyncUserId(req);
    for (const rawId of tradeIds.slice(0, 60)) {
      const safeId = String(rawId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
      if (safeId) await store.deleteUserSubDoc(userId, "paperTrades", safeId);
    }
    res.json({ ok: true });
  });

  app.get("/api/sync/ai-memory/:symbol", requireFullAuth, async (req: Request, res: Response) => {
    const sym = String(req.params.symbol || "").toUpperCase();
    if (!VALID_SYMBOL.test(sym)) {
      res.status(400).json({ ok: false, error: "Invalid symbol." });
      return;
    }
    const doc = await store.getUserSubDoc(getSyncUserId(req), "modelMemories", sym);
    res.json({ ok: true, memory: doc });
  });

  app.put("/api/sync/ai-memory/:symbol", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const sym = String(req.params.symbol || "").toUpperCase();
    if (!VALID_SYMBOL.test(sym)) {
      res.status(400).json({ ok: false, error: "Invalid symbol." });
      return;
    }
    const safe = sanitizeJsonObject(req.body, 48_000);
    if (!safe) {
      res.status(400).json({ ok: false, error: "Invalid AI memory payload." });
      return;
    }
    await store.setUserSubDoc(getSyncUserId(req), "modelMemories", sym, { ...safe, symbol: sym });
    res.json({ ok: true });
  });

  app.delete("/api/sync/ai-memory/:symbol", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const sym = String(req.params.symbol || "").toUpperCase();
    if (!VALID_SYMBOL.test(sym)) {
      res.status(400).json({ ok: false, error: "Invalid symbol." });
      return;
    }
    await store.deleteUserSubDoc(getSyncUserId(req), "modelMemories", sym);
    res.json({ ok: true });
  });

  app.get("/api/sync/training-runs", requireFullAuth, async (req: Request, res: Response) => {
    const symbolFilter =
      typeof req.query.symbol === "string" && req.query.symbol.trim()
        ? req.query.symbol.toUpperCase().trim()
        : null;
    const rows = await store.listUserSubCollection(getSyncUserId(req), "trainingRuns");
    const runs = rows
      .map((r) => ({ ...r.data, id: String(r.data.id ?? r.id) }))
      .filter((r) => {
        if (!symbolFilter) return true;
        return String((r as Record<string, unknown>).symbol ?? "").toUpperCase() === symbolFilter;
      })
      .sort((a, b) =>
        String((b as Record<string, unknown>).createdAtUtc ?? "").localeCompare(
          String((a as Record<string, unknown>).createdAtUtc ?? "")
        )
      )
      .slice(0, 25);

    res.json({ ok: true, runs });
  });

  app.post("/api/sync/training-runs", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const safe = sanitizeJsonObject(req.body, 8_000);
    if (!safe) {
      res.status(400).json({ ok: false, error: "Invalid training run payload." });
      return;
    }
    const sym = String(safe.symbol || "XAUUSD").toUpperCase();
    if (!VALID_SYMBOL.test(sym)) {
      res.status(400).json({ ok: false, error: "Invalid symbol." });
      return;
    }
    const runId = `run_${sym}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const record = {
      ...safe,
      id: runId,
      symbol: sym,
      status: "COMPLETED",
      createdAtUtc: new Date().toISOString(),
      persistedToCloud: true,
    };
    await store.setUserSubDoc(getSyncUserId(req), "trainingRuns", runId, record);
    res.status(201).json({ ok: true, run: record });
  });

  app.delete("/api/sync/training-runs/:symbol", requireCsrfOrigin, requireFullAuth, async (req: Request, res: Response) => {
    const sym = String(req.params.symbol || "").toUpperCase();
    if (!VALID_SYMBOL.test(sym)) {
      res.status(400).json({ ok: false, error: "Invalid symbol." });
      return;
    }
    const userId = getSyncUserId(req);
    const rows = await store.listUserSubCollection(userId, "trainingRuns");
    for (const r of rows) {
      if (String(r.data.symbol ?? "").toUpperCase() === sym) {
        await store.deleteUserSubDoc(userId, "trainingRuns", r.id);
      }
    }
    res.json({ ok: true });
  });

  const listActiveSessions = async (): Promise<ServerSessionRecord[]> => {
    pruneExpiredSessions(mem.sessions);
    const persisted = await store.listActiveSessions().catch(() => []);
    const merged = new Map<string, ServerSessionRecord>();
    const now = Date.now();
    for (const s of persisted) {
      if (s.expiresAtMs > now) merged.set(s.sid, s);
    }
    for (const [sid, s] of mem.sessions.entries()) {
      if (s.expiresAtMs > now) merged.set(sid, s);
    }
    return Array.from(merged.values()).sort((a, b) => b.createdAtMs - a.createdAtMs);
  };

  const revokeSession = async (sid: string): Promise<void> => {
    mem.sessions.delete(sid);
    await store.deleteSession(sid).catch(() => {});
  };

  const revokeOtherSessions = async (keepSid: string): Promise<number> => {
    const all = await listActiveSessions();
    let count = 0;
    for (const s of all) {
      if (s.sid !== keepSid) {
        mem.sessions.delete(s.sid);
        await store.deleteSession(s.sid).catch(() => {});
        count += 1;
      }
    }
    return count;
  };

  const revokeUserSessions = async (userId: string): Promise<number> => {
    const all = await listActiveSessions();
    let count = 0;
    for (const s of all) {
      if (s.user.userId === userId) {
        mem.sessions.delete(s.sid);
        count += 1;
      }
    }
    await store.deleteUserSessions(userId).catch(() => {});
    return count;
  };

  return {
    requireFullAuth,
    requireAdmin,
    requireCsrfOrigin,
    store,
    listActiveSessions,
    revokeSession,
    revokeOtherSessions,
    revokeUserSessions,
    setAuditHook: (fn) => {
      auditHook = fn;
    },
  };
}



