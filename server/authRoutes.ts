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
  getAdminApprovalPassword,
  verifyAdminSecondPassword,
} from "./authSecurity";
import {
  AuthAndSyncStore,
  type PublicLoginRequest,
  type PublicUserRecord,
  type StoredLoginRequest,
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

export interface AuthMiddlewareBundle {
  requireFullAuth: (req: Request, res: Response, next: NextFunction) => void;
  requireAdmin: (req: Request, res: Response, next: NextFunction) => void;
  requireCsrfOrigin: (req: Request, res: Response, next: NextFunction) => void;
  /** The backing store (single firebase-admin app + local fallback) — shared with ML routes. */
  store: AuthAndSyncStore;
}

export function registerAuthAndSyncRoutes(
  app: Express,
  opts: { isElectronRuntime: boolean; store?: AuthAndSyncStore }
): AuthMiddlewareBundle {
  const mem = getGlobalAuthMemory(opts.isElectronRuntime);
  const store = opts.store ?? new AuthAndSyncStore();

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
    const envApprovalPass = getAdminApprovalPassword();
    const masterConfigured = envPass.length >= PASSWORD_MIN_LENGTH;
    const approvalPassConfigured = envApprovalPass.length >= 6;
    const claimedMaster = masterConfigured ? null : await store.getClaimedMasterAdmin();
    const needsMasterSetup = !masterConfigured && !claimedMaster;
    return {
      envUser,
      envPass,
      envApprovalPass,
      masterConfigured,
      approvalPassConfigured,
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
      approvalPassConfigured: masterState.approvalPassConfigured,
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
      if (cleanUser === masterState.envUser && plainPass === masterState.envPass) {
        matchedRole = "admin";
        matchedUserId = "master-env";
        matchedDisplayName = "Master Administrator";
        matchedEmail = configuredAdminEmail;
      }
    } else if (masterState.claimedMaster) {
      if (
        cleanUser === masterState.claimedMaster.username &&
        verifyPassword(plainPass, masterState.claimedMaster.salt, masterState.claimedMaster.hash)
      ) {
        matchedRole = "admin";
        matchedUserId = "master-claimed";
        matchedDisplayName = "Master Administrator";
        matchedEmail = configuredAdminEmail;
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

    if (matchedRole && matchedUserId && !matchedEmail) {
      res.status(503).json({
        ok: false,
        code: "ADMIN_EMAIL_UNCONFIGURED",
        error: "Admin notification email is not configured. Set APP_ADMIN_EMAIL or NOTIFY_EMAIL in server environment.",
      });
      return;
    }

    if (!matchedRole || !matchedUserId || !matchedEmail) {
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

    // Require Stage 2 (Admin Approval with Second Password + SMTP Email OTP)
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

    const isAdmin = matchedRole === "admin";
    res.json({
      ok: true,
      stage: "approval_pending",
      requestId: loginReq.requestId,
      username: cleanUser,
      isAdminLogin: isAdmin,
      emailMasked: maskEmail(matchedEmail),
      message: isAdmin
        ? "ایمیل تایید برای مدیر ارسال شد. لطفا رمز دوم مدیر را وارد فرمایید."
        : "مشخصات مرحله اول تایید شد. در انتظار تایید مدیر با رمز دوم برای ارسال کد یکبارمصرف.",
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

  // Interactive Approval Form for Admin Email Link
  app.get("/api/auth/approve-magic/:requestId/:token", async (req: Request, res: Response) => {
    const requestId = String(req.params.requestId || "");
    const token = String(req.params.token || "");
    const tokenHash = sha256Hex(token);
    const pendingToken = mem.approvalTokens.get(tokenHash) ?? (await store.getApprovalToken(tokenHash));
    if (!pendingToken || pendingToken.requestId !== requestId || pendingToken.expiresAtMs <= Date.now()) {
      res.status(400).send(renderApprovalHtmlPage({ error: "لینک تایید منقضی شده یا نامعتبر است. (Approval link expired or invalid.)" }));
      return;
    }

    const loginReq = await store.getLoginRequest(requestId);
    if (!loginReq || loginReq.completed || loginReq.rejected) {
      res.status(400).send(renderApprovalHtmlPage({ error: "این درخواست قبلاً پردازش شده یا لغو گردیده است. (Request already completed or rejected.)" }));
      return;
    }

    if (loginReq.approved) {
      res.send(renderApprovalHtmlPage({
        success: `این درخواست قبلاً تایید شده و کد یکبارمصرف به ایمیل ${escapeHtml(loginReq.email)} ارسال گردیده است.`,
        loginReq,
      }));
      return;
    }

    res.send(renderApprovalHtmlPage({
      loginReq,
      token,
      requestId,
    }));
  });

  // Alias /approve for clean URLs
  app.get("/approve", async (req: Request, res: Response) => {
    const requestId = String(req.query.requestId || "");
    const token = String(req.query.token || "");
    if (!requestId) {
      res.status(400).send(renderApprovalHtmlPage({ error: "شناسه درخواست مشخص نشده است." }));
      return;
    }
    const loginReq = await store.getLoginRequest(requestId);
    if (!loginReq) {
      res.status(404).send(renderApprovalHtmlPage({ error: "درخواست ورود یافت نشد." }));
      return;
    }
    res.send(renderApprovalHtmlPage({ loginReq, token, requestId }));
  });

  // Verify Admin Second Password and dispatch OTP (with brute-force lockout)
  app.post(
    "/api/auth/approve-with-second-password",
    requireCsrfOrigin,
    async (req: Request, res: Response) => {
    const approveLockKey = `apv_${getClientLockoutKey(req, mem.sessionSecret)}`;
    const existingApproveLock = await store.getLockout(approveLockKey);
    const approveRetryAfter = getLockoutRetryAfterSeconds(existingApproveLock);
    const isJson = req.headers["content-type"]?.includes("application/json") || req.xhr;
    if (approveRetryAfter > 0) {
      res.setHeader("Retry-After", String(approveRetryAfter));
      const err = `Too many failed approval attempts. Try again in ${approveRetryAfter}s.`;
      if (isJson) return res.status(429).json({ ok: false, code: "LOCKED_OUT", retryAfterSec: approveRetryAfter, error: err });
      return res.status(429).send(renderApprovalHtmlPage({ error: err }));
    }

    const body = (req.body || {}) as {
      requestId?: unknown;
      token?: unknown;
      secondPassword?: unknown;
    };
    const requestId = String(body.requestId || "").trim();
    const token = String(body.token || "").trim();
    const secondPassword = String(body.secondPassword || "").trim();

    if (!requestId || !secondPassword) {
      const err = "شناسه درخواست و رمز دوم الزامی است. (Request ID and Second Password are required.)";
      if (isJson) return res.status(400).json({ ok: false, error: err });
      return res.status(400).send(renderApprovalHtmlPage({ error: err, requestId, token }));
    }

    // Token check if supplied from email link (checked against durable store as well as RAM)
    const tokenHash = token ? sha256Hex(token) : "";
    if (token) {
      const pendingToken = mem.approvalTokens.get(tokenHash) ?? (await store.getApprovalToken(tokenHash));
      if (!pendingToken || pendingToken.requestId !== requestId || pendingToken.expiresAtMs <= Date.now()) {
        const err = "لینک تایید منقضی شده یا نامعتبر است. (Approval token expired or invalid.)";
        if (isJson) return res.status(400).json({ ok: false, error: err });
        return res.status(400).send(renderApprovalHtmlPage({ error: err, requestId }));
      }
    }

    const loginReq = await store.getLoginRequest(requestId);
    if (!loginReq || loginReq.completed || loginReq.rejected) {
      const err = "درخواست ورود یافت نشد یا قبلاً پردازش شده است.";
      if (isJson) return res.status(400).json({ ok: false, error: err });
      return res.status(400).send(renderApprovalHtmlPage({ error: err, requestId }));
    }

    // Verify Admin Second Password (different from first password)
    const verifyRes = verifyAdminSecondPassword({ candidate: secondPassword });
    if (!verifyRes.valid) {
      const nextLock = recordFailedAttempt(existingApproveLock);
      await store.saveLockout(approveLockKey, nextLock);
      const err = verifyRes.error || "رمز دوم مدیر نادرست است.";
      if (isJson) return res.status(401).json({ ok: false, error: err });
      return res.status(401).send(renderApprovalHtmlPage({ error: err, loginReq, requestId, token }));
    }

    await store.clearLockout(approveLockKey);
    if (token) {
      mem.approvalTokens.delete(tokenHash);
      await store.deleteApprovalToken(tokenHash).catch(() => {});
    }

    const otpCode = generateOtpCode();
    await store.approveLoginRequest(requestId, otpCode, OTP_TTL_MS);

    const emailRes = await sendUserOtpEmail({
      toEmail: loginReq.email,
      username: loginReq.username,
      otpCode,
      expiresMinutes: 10,
    });

    const successMsg = `درخواست ورود ${loginReq.username} با موفقیت تایید شد! کد یکبارمصرف به ایمیل ${loginReq.email} ارسال گردید.`;

    if (isJson) {
      return res.json({
        ok: true,
        requestId,
        otpDispatched: emailRes.ok,
        emailError: emailRes.error,
        message: successMsg,
      });
    }

    return res.send(renderApprovalHtmlPage({
      success: successMsg,
      loginReq,
    }));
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
      res.status(201).json({ ok: true, user: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not create user.";
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.patch("/api/admin/users/:userId", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const userId = String(req.params.userId || "");
    const body = req.body as {
      active?: unknown;
      displayName?: unknown;
      email?: unknown;
      newPassword?: unknown;
    } | null;

    const patch: { active?: boolean; displayName?: string; email?: string; newPlainPassword?: string } = {};
    if (typeof body?.active === "boolean") patch.active = body.active;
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

    res.json({ ok: true, user: updated });
  });

  app.delete("/api/admin/users/:userId", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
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
    res.json({ ok: true });
  });

  app.get("/api/admin/pending-logins", requireAdmin, async (_req: Request, res: Response) => {
    const requests = await store.listPendingLoginRequests();
    res.json({ ok: true, requests });
  });

  app.post("/api/admin/pending-logins/:requestId/approve", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const requestId = String(req.params.requestId || "");
    const body = req.body as { secondPassword?: unknown } | null;
    const secondPassword = String(body?.secondPassword || "").trim();

    if (!secondPassword) {
      res.status(400).json({
        ok: false,
        code: "SECOND_PASSWORD_REQUIRED",
        error: "لطفا رمز دوم مدیر را جهت تایید وارد فرمایید. (Admin second password is required.)",
      });
      return;
    }

    const verifyRes = verifyAdminSecondPassword({ candidate: secondPassword });
    if (!verifyRes.valid) {
      res.status(401).json({
        ok: false,
        code: "INVALID_SECOND_PASSWORD",
        error: verifyRes.error || "رمز دوم مدیر نادرست است یا با رمز اول یکسان است.",
      });
      return;
    }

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

    res.json({
      ok: true,
      requestId,
      otpDispatched: emailRes.ok,
      emailError: emailRes.error,
    });
  });

  app.post("/api/admin/pending-logins/:requestId/reject", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const requestId = String(req.params.requestId || "");
    await store.rejectLoginRequest(requestId);
    res.json({ ok: true });
  });

  app.post("/api/admin/smtp-test", requireCsrfOrigin, requireAdmin, async (req: Request, res: Response) => {
    const body = req.body as { testEmail?: unknown } | null;
    const testEmail = typeof body?.testEmail === "string" ? body.testEmail.trim() : undefined;
    const result = await testSmtpConnection(testEmail);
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

  return {
    requireFullAuth,
    requireAdmin,
    requireCsrfOrigin,
    store,
  };
}

function escapeHtml(val: string): string {
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderApprovalHtmlPage(params: {
  loginReq?: StoredLoginRequest | null;
  requestId?: string;
  token?: string;
  error?: string;
  success?: string;
}): string {
  const req = params.loginReq;
  return `<!DOCTYPE html>
<html dir="rtl" lang="fa">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Market Radar — تایید ورود با رمز دوم مدیر</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: #0B0F17;
      color: #E2E8F0;
      font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .card {
      max-width: 480px;
      width: 100%;
      background: #131A26;
      border: 1px solid #1E293B;
      border-radius: 14px;
      padding: 32px 28px;
      box-shadow: 0 20px 40px rgba(0,0,0,0.5);
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      background: #1E293B;
      color: #F59E0B;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 1px;
      border-radius: 6px;
      margin-bottom: 12px;
      text-transform: uppercase;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 20px;
      color: #F8FAFC;
    }
    p.desc {
      margin: 0 0 20px;
      font-size: 13px;
      color: #94A3B8;
      line-height: 1.6;
    }
    .meta-box {
      background: #0B0F17;
      border: 1px solid #334155;
      border-radius: 8px;
      padding: 14px 16px;
      margin-bottom: 20px;
      font-size: 13px;
    }
    .meta-row {
      display: flex;
      justify-content: space-between;
      margin: 6px 0;
    }
    .meta-label { color: #64748B; }
    .meta-val { color: #CBD5E1; font-weight: 600; font-family: monospace; }
    .input-group {
      margin-bottom: 20px;
      text-align: right;
    }
    label {
      display: block;
      font-size: 12px;
      font-weight: 600;
      color: #CBD5E1;
      margin-bottom: 8px;
    }
    input[type="password"] {
      width: 100%;
      padding: 12px 14px;
      background: #0B0F17;
      border: 1px solid #334155;
      border-radius: 8px;
      color: #F8FAFC;
      font-size: 14px;
      outline: none;
      transition: border-color 0.15s;
    }
    input[type="password"]:focus {
      border-color: #3B82F6;
    }
    .btn-submit {
      width: 100%;
      padding: 13px;
      background: #10B981;
      color: #0B0F17;
      font-size: 14px;
      font-weight: 700;
      border: none;
      border-radius: 8px;
      cursor: pointer;
      transition: background 0.15s;
    }
    .btn-submit:hover {
      background: #059669;
    }
    .alert-error {
      background: rgba(239, 68, 68, 0.12);
      border: 1px solid #EF4444;
      color: #FCA5A5;
      border-radius: 8px;
      padding: 12px;
      font-size: 13px;
      margin-bottom: 20px;
      line-height: 1.5;
    }
    .alert-success {
      background: rgba(16, 185, 129, 0.12);
      border: 1px solid #10B981;
      color: #6EE7B7;
      border-radius: 8px;
      padding: 14px;
      font-size: 13px;
      margin-bottom: 20px;
      line-height: 1.5;
    }
    .helper {
      font-size: 11px;
      color: #64748B;
      margin-top: 6px;
    }
    .footer-note {
      text-align: center;
      margin-top: 24px;
      font-size: 11px;
      color: #475569;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Market Radar · Security Vault</div>
    <h1>تایید ورود با رمز دوم مدیر</h1>
    <p class="desc">جهت تایید نهایی درخواست ورود و ارسال کد یکبارمصرف (OTP) به ایمیل، رمز دوم مدیر الزامی است.</p>

    ${params.error ? `<div class="alert-error">${escapeHtml(params.error)}</div>` : ""}
    ${params.success ? `<div class="alert-success">${escapeHtml(params.success)}</div>` : ""}

    ${
      req
        ? `<div class="meta-box">
            <div class="meta-row"><span class="meta-label">نام کاربری:</span><span class="meta-val">${escapeHtml(req.username)}</span></div>
            <div class="meta-row"><span class="meta-label">ایمیل مقصد:</span><span class="meta-val">${escapeHtml(req.email)}</span></div>
            <div class="meta-row"><span class="meta-label">آدرس IP:</span><span class="meta-val">${escapeHtml(req.ip)}</span></div>
            <div class="meta-row"><span class="meta-label">شناسه درخواست:</span><span class="meta-val">${escapeHtml(req.requestId.slice(0, 16))}...</span></div>
          </div>`
        : ""
    }

    ${
      !params.success && (params.requestId || req?.requestId)
        ? `<form method="POST" action="/api/auth/approve-with-second-password">
            <input type="hidden" name="requestId" value="${escapeHtml(params.requestId || req?.requestId || "")}" />
            <input type="hidden" name="token" value="${escapeHtml(params.token || "")}" />
            <div class="input-group">
              <label for="secondPassword">رمز دوم مدیر (متفاوت از رمز اول ورود):</label>
              <input type="password" id="secondPassword" name="secondPassword" placeholder="رمز دوم مدیر را وارد کنید..." required autofocus />
              <div class="helper">این رمز در متغیر APP_ADMIN_APPROVAL_PASS تعریف شده و با رمز اول متفاوت است.</div>
            </div>
            <button type="submit" class="btn-submit">تایید و ارسال کد یکبارمصرف (OTP)</button>
          </form>`
        : ""
    }

    <div style="text-align:center;margin-top:16px;">
      <a href="${escapeHtml(`${resolvePublicSiteOrigin()}/?adminPanel=approvals${params.requestId || req?.requestId ? `&requestId=${encodeURIComponent(params.requestId || req?.requestId || "")}` : ""}`)}" style="color:#F59E0B;font-size:12px;text-decoration:none;">
        باز کردن پنل مدیریت در سایت اصلی / Open Admin Panel
      </a>
    </div>

    <div class="footer-note">Market Radar Strictly Read-Only Terminal · SMTP 2FA Gate</div>
  </div>
</body>
</html>`;
}

