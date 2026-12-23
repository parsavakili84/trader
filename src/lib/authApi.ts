/**
 * Authenticated API client helpers using HttpOnly server session cookies (`credentials: 'include'`).
 * Supports Username/Password + Admin-Approved SMTP Email 2FA.
 * Zero Firebase Auth, Zero Google OAuth.
 */

import { getApiUrl } from "../quant/apiBase";

export type AuthRole = "admin" | "member";

export interface SessionUser {
  userId: string;
  username: string;
  email: string;
  displayName: string;
  role: AuthRole;
}

export interface SmtpStatus {
  configured: boolean;
  host: string | null;
  port: number | null;
  from: string | null;
  adminEmailConfigured: boolean;
}

export interface AuthSessionState {
  authenticated: boolean;
  user: SessionUser | null;
  role: AuthRole | null;
  masterConfigured: boolean;
  needsMasterSetup: boolean;
  approvalPassConfigured?: boolean;
  smtpStatus: SmtpStatus;
  storageBackend: "firestore" | "local-fallback";
  storageNotice: string | null;
  lockoutRetryAfterSec: number;
}

export interface ManagedUser {
  userId: string;
  username: string;
  email: string;
  displayName: string;
  role: AuthRole;
  active: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface PendingLoginItem {
  requestId: string;
  userId: string;
  username: string;
  email: string;
  role: AuthRole;
  ip: string;
  userAgent: string;
  approved: boolean;
  rejected: boolean;
  createdAtMs: number;
  approvedAtMs: number | null;
}

type UnauthorizedListener = (code: string) => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function onApiUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(code: string): void {
  for (const listener of unauthorizedListeners) {
    try {
      listener(code);
    } catch {
      // ignore
    }
  }
}

export async function apiFetch(
  path: string,
  init: RequestInit = {},
  options?: { suppressAuthRedirect?: boolean }
): Promise<Response> {
  const res = await fetch(getApiUrl(path), {
    ...init,
    credentials: "include",
    headers: {
      ...(init.headers || {}),
    },
  });

  if (
    !options?.suppressAuthRedirect &&
    res.status === 401 &&
    !path.startsWith("/api/auth/")
  ) {
    const clone = res.clone();
    const payload = (await clone.json().catch(() => null)) as { code?: string } | null;
    notifyUnauthorized(payload?.code || "AUTH_REQUIRED");
  }

  return res;
}

export async function fetchAuthSession(): Promise<AuthSessionState> {
  const res = await apiFetch("/api/auth/session", { method: "GET" }, { suppressAuthRedirect: true });
  const data = (await res.json()) as Partial<AuthSessionState> & { ok?: boolean };
  if (!res.ok || !data.ok) {
    throw new Error("Could not verify session status.");
  }
  return {
    authenticated: Boolean(data.authenticated),
    user: data.user ?? null,
    role: data.role ?? null,
    masterConfigured: Boolean(data.masterConfigured),
    needsMasterSetup: Boolean(data.needsMasterSetup),
    approvalPassConfigured: Boolean(data.approvalPassConfigured),
    smtpStatus: data.smtpStatus || {
      configured: false,
      host: null,
      port: null,
      from: null,
      adminEmailConfigured: false,
    },
    storageBackend: data.storageBackend || "local-fallback",
    storageNotice: data.storageNotice ?? null,
    lockoutRetryAfterSec: Number(data.lockoutRetryAfterSec || 0),
  };
}

export async function bootstrapMasterAdmin(
  username: string,
  password: string,
  confirmPassword: string
): Promise<{ ok: boolean; error?: string; user?: SessionUser }> {
  const res = await apiFetch(
    "/api/auth/bootstrap-master",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password, confirmPassword }),
    },
    { suppressAuthRedirect: true }
  );
  const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; user?: SessionUser } | null;
  if (!res.ok || !data?.ok) {
    return { ok: false, error: data?.error || "Could not register Master Admin." };
  }
  return { ok: true, user: data.user };
}

export async function loginWithCredentials(
  username: string,
  password: string
): Promise<{
  ok: boolean;
  stage?: "authenticated" | "approval_pending";
  requestId?: string;
  username?: string;
  isAdminLogin?: boolean;
  emailMasked?: string;
  user?: SessionUser;
  error?: string;
  code?: string;
  retryAfterSec?: number;
  remainingAttempts?: number;
}> {
  const res = await apiFetch(
    "/api/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    },
    { suppressAuthRedirect: true }
  );
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    stage?: "authenticated" | "approval_pending";
    requestId?: string;
    username?: string;
    isAdminLogin?: boolean;
    emailMasked?: string;
    user?: SessionUser;
    error?: string;
    code?: string;
    retryAfterSec?: number;
    remainingAttempts?: number;
  } | null;

  if (!res.ok || !data?.ok) {
    return {
      ok: false,
      code: data?.code,
      error: data?.error || "Invalid username or password.",
      retryAfterSec: Number(data?.retryAfterSec || 0),
      remainingAttempts: data?.remainingAttempts,
    };
  }
  return { ...data, ok: true };
}

export async function fetchLoginStatus(requestId: string): Promise<{
  ok: boolean;
  approved?: boolean;
  rejected?: boolean;
  completed?: boolean;
  emailMasked?: string;
  otpExpiresAtMs?: number | null;
  error?: string;
}> {
  const res = await apiFetch(
    `/api/auth/login-status/${encodeURIComponent(requestId)}`,
    { method: "GET" },
    { suppressAuthRedirect: true }
  );
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    approved?: boolean;
    rejected?: boolean;
    completed?: boolean;
    emailMasked?: string;
    otpExpiresAtMs?: number | null;
    error?: string;
  } | null;
  if (!res.ok || !data?.ok) {
    return { ok: false, error: data?.error || "Could not verify request status." };
  }
  return { ...data, ok: true };
}

export async function verifyLoginOtp(
  requestId: string,
  otpCode: string
): Promise<{
  ok: boolean;
  stage?: "authenticated";
  user?: SessionUser;
  error?: string;
  code?: string;
  remainingAttempts?: number;
}> {
  const res = await apiFetch(
    "/api/auth/verify-otp",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, otpCode }),
    },
    { suppressAuthRedirect: true }
  );
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    stage?: "authenticated";
    user?: SessionUser;
    error?: string;
    code?: string;
    remainingAttempts?: number;
  } | null;

  if (!res.ok || !data?.ok) {
    return {
      ok: false,
      code: data?.code,
      error: data?.error || "Invalid verification code.",
      remainingAttempts: data?.remainingAttempts,
    };
  }
  return { ...data, ok: true };
}

export async function logoutSession(): Promise<void> {
  await apiFetch(
    "/api/auth/logout",
    { method: "POST" },
    { suppressAuthRedirect: true }
  ).catch(() => {});
}

/* --------------------------- Admin APIs --------------------------- */

export async function listAdminUsers(): Promise<{
  users: ManagedUser[];
  storageBackend: "firestore" | "local-fallback";
  storageNotice: string | null;
  smtpStatus: SmtpStatus;
}> {
  const res = await apiFetch("/api/admin/users", { method: "GET" });
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    users?: ManagedUser[];
    storageBackend?: "firestore" | "local-fallback";
    storageNotice?: string | null;
    smtpStatus?: SmtpStatus;
  } | null;
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || "Could not load users.");
  }
  return {
    users: data.users || [],
    storageBackend: data.storageBackend || "local-fallback",
    storageNotice: data.storageNotice ?? null,
    smtpStatus: data.smtpStatus || {
      configured: false,
      host: null,
      port: null,
      from: null,
      adminEmailConfigured: false,
    },
  };
}

export async function createAdminUser(payload: {
  username: string;
  email: string;
  displayName: string;
  password: string;
  role: AuthRole;
}): Promise<ManagedUser> {
  const res = await apiFetch("/api/admin/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    user?: ManagedUser;
  } | null;
  if (!res.ok || !data?.ok || !data.user) {
    throw new Error(data?.error || "Could not create user.");
  }
  return data.user;
}

export async function updateAdminUser(
  userId: string,
  patch: { active?: boolean; displayName?: string; email?: string; newPassword?: string }
): Promise<ManagedUser> {
  const res = await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    user?: ManagedUser;
  } | null;
  if (!res.ok || !data?.ok || !data.user) {
    throw new Error(data?.error || "Could not update user.");
  }
  return data.user;
}

export async function deleteAdminUser(userId: string): Promise<void> {
  const res = await apiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || "Could not delete user.");
  }
}

export async function listPendingLoginRequests(): Promise<PendingLoginItem[]> {
  const res = await apiFetch("/api/admin/pending-logins", { method: "GET" });
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    requests?: PendingLoginItem[];
  } | null;
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || "Could not load login requests.");
  }
  return data.requests || [];
}

export const listPendingLogins = listPendingLoginRequests;

export async function approvePendingLogin(
  requestId: string,
  secondPassword: string
): Promise<{ ok: boolean; otpDispatched: boolean; emailError?: string }> {
  const res = await apiFetch(`/api/admin/pending-logins/${encodeURIComponent(requestId)}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secondPassword }),
  });
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    otpDispatched?: boolean;
    emailError?: string;
    error?: string;
  } | null;
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || "Could not approve login request.");
  }
  return { ok: true, otpDispatched: Boolean(data.otpDispatched), emailError: data.emailError };
}

export async function approveWithSecondPassword(
  requestId: string,
  secondPassword: string,
  token?: string
): Promise<{ ok: boolean; otpDispatched: boolean; emailError?: string; message?: string }> {
  const res = await apiFetch("/api/auth/approve-with-second-password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId, secondPassword, token }),
  });
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    otpDispatched?: boolean;
    emailError?: string;
    message?: string;
    error?: string;
  } | null;
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || "رمز دوم مدیر نادرست است.");
  }
  return {
    ok: true,
    otpDispatched: Boolean(data.otpDispatched),
    emailError: data.emailError,
    message: data.message,
  };
}

export async function rejectPendingLogin(requestId: string): Promise<void> {
  const res = await apiFetch(`/api/admin/pending-logins/${encodeURIComponent(requestId)}/reject`, {
    method: "POST",
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || "Could not reject login request.");
  }
}

export async function testSmtpServer(testEmail?: string): Promise<{ ok: boolean; error?: string; messageId?: string }> {
  const res = await apiFetch("/api/admin/smtp-test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ testEmail }),
  });
  return (await res.json().catch(() => ({ ok: false, error: "Network error" }))) as { ok: boolean; error?: string; messageId?: string };
}
