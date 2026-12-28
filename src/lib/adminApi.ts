/**
 * Frontend API Client for the Full-Site Granular Admin Control Center (`/api/admin/*` & `/api/site/runtime-config`).
 */

import { apiFetch } from "./authApi";
import type {
  ActiveLockoutInfo,
  ActiveSessionInfo,
  AdminAuditLogItem,
  AdminBotsSummary,
  AdminOverviewPayload,
  AnnouncementAudience,
  AnnouncementSeverity,
  EmailAccent,
  EmailLogItem,
  PublicSiteRuntimeConfig,
  SiteAdminConfig,
  SiteAnnouncement,
} from "./adminTypes";
import type { SmtpStatus } from "./authApi";

async function adminJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data;
}

export async function fetchPublicSiteRuntimeConfig(): Promise<PublicSiteRuntimeConfig | null> {
  try {
    const res = await apiFetch("/api/site/runtime-config", { credentials: "include" });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; runtime?: PublicSiteRuntimeConfig };
    return data.ok && data.runtime ? data.runtime : null;
  } catch {
    return null;
  }
}

export async function fetchAdminOverview(): Promise<AdminOverviewPayload> {
  const data = await adminJson<{ ok: boolean; overview: AdminOverviewPayload }>("/api/admin/overview");
  return data.overview;
}

export async function fetchSiteAdminConfig(): Promise<SiteAdminConfig> {
  const data = await adminJson<{ ok: boolean; config: SiteAdminConfig }>("/api/admin/site-config");
  return data.config;
}

export async function saveSiteAdminConfig(config: SiteAdminConfig): Promise<SiteAdminConfig> {
  const data = await adminJson<{ ok: boolean; config: SiteAdminConfig }>("/api/admin/site-config", {
    method: "PUT",
    body: JSON.stringify(config),
  });
  return data.config;
}

export async function resetSiteAdminConfig(): Promise<SiteAdminConfig> {
  const data = await adminJson<{ ok: boolean; config: SiteAdminConfig }>("/api/admin/site-config/reset", {
    method: "POST",
    body: JSON.stringify({}),
  });
  return data.config;
}

export async function fetchEmailLogs(): Promise<{ logs: EmailLogItem[]; smtpStatus: SmtpStatus }> {
  const data = await adminJson<{ ok: boolean; logs: EmailLogItem[]; smtpStatus: SmtpStatus }>(
    "/api/admin/emails/logs"
  );
  return { logs: data.logs ?? [], smtpStatus: data.smtpStatus };
}

export async function clearEmailLogs(): Promise<void> {
  await adminJson("/api/admin/emails/logs", { method: "DELETE" });
}

export async function sendAdminCustomEmail(payload: {
  targetMode: "single" | "user" | "all_users" | "all_members" | "all_admins";
  customEmail?: string;
  userId?: string;
  subject: string;
  title?: string;
  message: string;
  accent?: EmailAccent;
}): Promise<{
  ok: boolean;
  sentCount: number;
  failedCount: number;
  totalAttempted: number;
  errors?: string[];
}> {
  return adminJson("/api/admin/emails/send", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchAdminNotifications(): Promise<{
  announcements: SiteAnnouncement[];
}> {
  const data = await adminJson<{ ok: boolean; announcements: SiteAnnouncement[] }>(
    "/api/admin/notifications"
  );
  return { announcements: data.announcements ?? [] };
}

export async function createAdminNotification(payload: {
  titleFa: string;
  titleEn?: string;
  bodyFa: string;
  bodyEn?: string;
  severity: AnnouncementSeverity;
  audience: AnnouncementAudience;
  pinned: boolean;
  active: boolean;
  pushToNotificationCenter: boolean;
  playSound: boolean;
  expiresHours?: number | null;
  alsoSendEmail?: boolean;
  alsoSendTelegram?: boolean;
}): Promise<{
  ok: boolean;
  announcement: SiteAnnouncement;
  emailDispatchedCount: number;
  telegramSent: boolean;
}> {
  return adminJson("/api/admin/notifications", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateAdminNotification(
  id: string,
  patch: Partial<Pick<SiteAnnouncement, "active" | "pinned" | "pushToNotificationCenter" | "severity" | "audience">>
): Promise<SiteAnnouncement> {
  const data = await adminJson<{ ok: boolean; announcement: SiteAnnouncement }>(
    `/api/admin/notifications/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    }
  );
  return data.announcement;
}

export async function deleteAdminNotification(id: string): Promise<void> {
  await adminJson(`/api/admin/notifications/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function testAdminTelegram(message?: string): Promise<{ ok: boolean; error?: string }> {
  return adminJson("/api/admin/notifications/test-telegram", {
    method: "POST",
    body: JSON.stringify({ message }),
  });
}

export async function fetchAdminSessions(): Promise<ActiveSessionInfo[]> {
  const data = await adminJson<{ ok: boolean; sessions: ActiveSessionInfo[] }>("/api/admin/sessions");
  return data.sessions ?? [];
}

export async function revokeAdminSession(sid: string): Promise<void> {
  await adminJson(`/api/admin/sessions/${encodeURIComponent(sid)}`, { method: "DELETE" });
}

export async function revokeAllOtherSessions(): Promise<{ revoked: number }> {
  return adminJson("/api/admin/sessions/revoke-others", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function fetchAdminLockouts(): Promise<ActiveLockoutInfo[]> {
  const data = await adminJson<{ ok: boolean; lockouts: ActiveLockoutInfo[] }>("/api/admin/lockouts");
  return data.lockouts ?? [];
}

export async function clearAdminLockout(keyHash: string): Promise<void> {
  await adminJson(`/api/admin/lockouts/${encodeURIComponent(keyHash)}`, { method: "DELETE" });
}

export async function clearAllAdminLockouts(): Promise<{ cleared: number }> {
  return adminJson("/api/admin/lockouts/clear-all", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function fetchAdminBotsSummary(): Promise<AdminBotsSummary> {
  const data = await adminJson<{ ok: boolean; bots: AdminBotsSummary }>("/api/admin/bots/summary");
  return data.bots;
}

export async function runAdminBotAction(payload: {
  target: "arena" | "aat" | "fvg" | "brain";
  action: string;
  profileId?: "gold" | "crypto" | "forex";
  symbol?: string;
  timeframe?: "1h" | "4h" | "1d";
  epochs?: number;
  years?: number;
}): Promise<{ ok: boolean; bots: AdminBotsSummary; result?: unknown }> {
  return adminJson("/api/admin/bots/action", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function forceAdminStorageFlush(): Promise<{ ok: boolean; summary?: unknown }> {
  return adminJson("/api/admin/system/flush", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function wakeAllAdminEngines(): Promise<{ ok: boolean }> {
  return adminJson("/api/admin/system/wake-all", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function fetchAdminAuditLogs(): Promise<AdminAuditLogItem[]> {
  const data = await adminJson<{ ok: boolean; logs: AdminAuditLogItem[] }>("/api/admin/audit-logs");
  return data.logs ?? [];
}

export async function clearAdminAuditLogs(): Promise<AdminAuditLogItem[]> {
  const data = await adminJson<{ ok: boolean; logs: AdminAuditLogItem[] }>("/api/admin/audit-logs", {
    method: "DELETE",
  });
  return data.logs ?? [];
}
