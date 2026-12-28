/**
 * Shared TypeScript types for the Full-Site Granular Admin Control Center.
 * Covers site-wide branding, module access control, maintenance mode,
 * email management (config, templates, delivery logs), notification & announcement management,
 * active sessions/lockouts, bots/arena/AI supervision, and audit logs.
 */

export type ModuleAccessLevel = "enabled" | "admin_only" | "disabled";

export type ManagedSiteModuleKey =
  | "overview"
  | "aat"
  | "fvg"
  | "mirza"
  | "arena"
  | "ai_history"
  | "smc_macro"
  | "research"
  | "gemini_briefing";

export type EmailCategory =
  | "admin_login_notice"
  | "user_otp"
  | "arena_alert"
  | "fvg_signal"
  | "admin_broadcast"
  | "smtp_test";

export type EmailAccent = "emerald" | "rose" | "amber" | "sky";

export interface EmailTemplateItem {
  subjectTemplate: string;
  heading: string;
  footerNote: string;
  enabled: boolean;
}

export interface AdminEmailSettings {
  masterEnabled: boolean;
  fromNameOverride: string;
  notifyEmailOverride: string;
  categories: {
    admin_login_notice: boolean;
    user_otp: boolean;
    arena_alert: boolean;
    fvg_signal: boolean;
    admin_broadcast: boolean;
  };
  templates: {
    admin_login_notice: EmailTemplateItem;
    user_otp: EmailTemplateItem;
    arena_alert: EmailTemplateItem;
    fvg_signal: EmailTemplateItem;
    admin_broadcast: EmailTemplateItem;
  };
}

export interface EmailLogItem {
  id: string;
  timestampUtc: string;
  category: EmailCategory;
  to: string;
  subject: string;
  status: "sent" | "failed" | "skipped";
  messageId?: string;
  error?: string;
  actor?: string;
}

export type AnnouncementSeverity = "info" | "success" | "warning" | "critical";
export type AnnouncementAudience = "all" | "members" | "admins";

export interface SiteAnnouncement {
  id: string;
  titleFa: string;
  titleEn: string;
  bodyFa: string;
  bodyEn: string;
  severity: AnnouncementSeverity;
  audience: AnnouncementAudience;
  pinned: boolean;
  active: boolean;
  pushToNotificationCenter: boolean;
  playSound: boolean;
  createdAtUtc: string;
  expiresAtUtc: string | null;
  createdBy: string;
}

export interface AdminNotificationPolicy {
  globalInAppEnabled: boolean;
  defaultSoundEnabled: boolean;
  defaultMinTier: "TIER_1_AND_2" | "TIER_1_ONLY";
  defaultSessionFilter: "LONDON_NY_ONLY" | "ALL_HOURS";
  defaultBearishReversalOverride: boolean;
  defaultCooldownMinutes: number;
  emailAlertsEnabled: boolean;
  telegramAlertsEnabled: boolean;
  arenaMilestoneAlerts: boolean;
  fvgHighConfAlerts: boolean;
  fvgMinConfidencePct: number;
}

export interface SiteBrandingConfig {
  siteNameFa: string;
  siteNameEn: string;
  subtitleFa: string;
  subtitleEn: string;
  welcomeBannerFa: string;
  welcomeBannerEn: string;
  defaultLang: "fa" | "en";
  defaultUiMode: "simple" | "advanced";
}

export interface SiteMarketDefaultsConfig {
  defaultSymbols: string[];
  primaryVenue: "binance" | "bybit";
  defaultTimeframeProfile: "swing" | "intraday" | "position";
  defaultScanIntervalSec: number;
  defaultDataMode: "live" | "demo";
  allowDemoModeSwitch: boolean;
}

export interface SiteMaintenanceConfig {
  enabled: boolean;
  titleFa: string;
  titleEn: string;
  messageFa: string;
  messageEn: string;
  allowAdminsBypass: boolean;
}

export interface SiteSecurityPolicyConfig {
  requireAdminApprovalForMembers: boolean;
  allowNewUserLogins: boolean;
  sessionTtlDays: number;
}

export interface SiteAdminConfig {
  version: number;
  updatedAtUtc: string;
  updatedBy: string;
  branding: SiteBrandingConfig;
  maintenance: SiteMaintenanceConfig;
  modules: Record<ManagedSiteModuleKey, ModuleAccessLevel>;
  marketDefaults: SiteMarketDefaultsConfig;
  security: SiteSecurityPolicyConfig;
  email: AdminEmailSettings;
  notifications: AdminNotificationPolicy;
}

/**
 * Safe subset exposed to ALL authenticated users (`GET /api/site/runtime-config`).
 * Never contains private emails, SMTP config, audit logs, or admin-only metadata.
 */
export interface PublicSiteRuntimeConfig {
  branding: SiteBrandingConfig;
  maintenance: SiteMaintenanceConfig;
  modules: Record<ManagedSiteModuleKey, ModuleAccessLevel>;
  marketDefaults: SiteMarketDefaultsConfig;
  notifications: {
    globalInAppEnabled: boolean;
    defaultSoundEnabled: boolean;
    defaultMinTier: "TIER_1_AND_2" | "TIER_1_ONLY";
    defaultSessionFilter: "LONDON_NY_ONLY" | "ALL_HOURS";
    defaultBearishReversalOverride: boolean;
    defaultCooldownMinutes: number;
  };
  announcements: SiteAnnouncement[];
  updatedAtUtc: string;
}

export interface ActiveSessionInfo {
  sidPrefix: string;
  sid: string;
  userId: string;
  username: string;
  email: string;
  displayName: string;
  role: "admin" | "member";
  createdAtMs: number;
  expiresAtMs: number;
  isCurrent: boolean;
}

export interface ActiveLockoutInfo {
  keyHash: string;
  failures: number;
  lockoutLevel: number;
  lastFailureAtMs: number;
  lockedUntilMs: number;
  retryAfterSec: number;
}

export type AuditLogCategory =
  | "users"
  | "auth"
  | "email"
  | "notifications"
  | "site_config"
  | "bots"
  | "ai"
  | "storage"
  | "security";

export interface AdminAuditLogItem {
  id: string;
  timestampUtc: string;
  actor: string;
  category: AuditLogCategory;
  action: string;
  target: string;
  summary: string;
}

export interface AdminArenaProfileBrief {
  profileId: "gold" | "crypto" | "forex";
  labelFa: string;
  labelEn: string;
  paused: boolean;
  generation: number;
  botCount: number;
  totalEquityUsd: number;
  startingEquityUsd: number;
  avgWinRatePct: number;
  topBotName: string;
  topBotReturnPct: number;
  lastTickAtUtc: string | null;
  tickIntervalMinutes: number;
  autoEvolve: boolean;
  emailAlertsEnabled: boolean;
}

export interface AdminBotsSummary {
  arenaProfiles: AdminArenaProfileBrief[];
  aat: {
    activeAccounts: number;
    dirtyAccounts: number;
    primaryPaused: boolean;
    primaryKillSwitch: boolean;
    primaryEquityUsd: number;
    primaryOpenPositions: number;
    primaryLastCycleUtc: string | null;
  };
  fvg: {
    activeAccounts: number;
    dirtyAccounts: number;
    primaryEnabled: boolean;
    primaryOpenTrades: number;
    primarySymbols: string[];
    primaryLastScanUtc: string | null;
  };
  brains: {
    totalSpecialists: number;
    busyScopes: string[];
    topSpecialists: Array<{
      scopeKey: string;
      symbol: string;
      timeframe: string;
      modelVersion: number;
      oosWinRatePct: number;
      oosProfitFactor: number;
      compositeScore: number;
      lossPatternsCount: number;
      trainedAtUtc: string;
    }>;
  };
}

export interface AdminOverviewPayload {
  server: {
    uptimeSec: number;
    nodeVersion: string;
    memoryRssMb: number;
    memoryHeapUsedMb: number;
    envMode: string;
    forexWeekend: boolean;
    timestampUtc: string;
  };
  storage: {
    backend: string;
    notice: string | null;
    writeGuard: {
      dayUtc: string;
      dailyWrites: number;
      dailyCheckpointWrites: number;
      dailyHardLimit: number;
      dailyCheckpointLimit: number;
      minuteWrites: number;
      minuteBurstLimit: number;
      throttledCount: number;
      lastWriteAtUtc: string | null;
    } | null;
    checkpoint: {
      intervalMs: number;
      lastFlushAtUtc: string | null;
      inFlight: boolean;
      totalFlushes: number;
      isDirty: {
        ml: boolean;
        arena: boolean;
        aat: boolean;
        fvg: boolean;
      };
      dirtyCounts: {
        ml: number;
        aat: number;
        fvg: number;
      };
    };
  };
  integrations: {
    smtpConfigured: boolean;
    smtpHost: string | null;
    smtpPort: number | null;
    smtpFrom: string | null;
    adminEmailConfigured: boolean;
    telegramConfigured: boolean;
    geminiConfigured: boolean;
  };
  counts: {
    totalUsers: number;
    activeUsers: number;
    adminUsers: number;
    pendingLogins: number;
    activeSessions: number;
    activeLockouts: number;
    emailsSent24h: number;
    emailsFailed24h: number;
    activeAnnouncements: number;
    auditEvents: number;
  };
  maintenanceEnabled: boolean;
  bots: AdminBotsSummary;
}
