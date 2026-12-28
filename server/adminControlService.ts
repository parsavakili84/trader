/**
 * Full-Site Granular Admin Control Center Backend Service & Express Routes.
 *
 * Manages and persists:
 * - Site-wide branding, defaults, module visibility matrix, maintenance mode, and security policies
 * - Full Email Management (runtime settings, template editor, custom/broadcast composer, delivery logs)
 * - Full Notification & Announcement Management (in-app banners, notification center pushes, Telegram test)
 * - Active Sessions & Brute-Force Lockouts inspection & revocation
 * - Unified Bots / Multi-Profile Arena / AAT / FVG / Isolated Market Brains supervision & actions
 * - Storage, Checkpoint Coordinator, Write-Guard, and Global Flush control
 * - Chronological Admin Audit Log
 */

import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import type { AuthAndSyncStore } from "./authStore";
import type { AuthMiddlewareBundle, ServerSessionRecord } from "./authRoutes";
import type { ArenaService } from "./arena/arenaService";
import type { AatService } from "./aat/aatService";
import type { FvgBotService } from "./fvg/fvgService";
import type { MarketBrainService } from "./arena/marketBrainService";
import type { ServerCheckpointCoordinator } from "./checkpointCoordinator";
import { getLockoutRetryAfterSeconds, isValidEmail } from "./authSecurity";
import {
  getSmtpStatus,
  isSmtpConfigured,
  sendCustomAdminEmail,
  setEmailDeliveryRecorder,
  setEmailRuntimeConfigProvider,
} from "./emailService";
import { isForexWeekendUtc } from "../src/quant/engine";
import {
  ARENA_PROFILE_IDS,
  ARENA_PROFILES,
  normalizeArenaProfileId,
  type ArenaProfileId,
} from "../src/quant/arenaTypes";
import type {
  ActiveLockoutInfo,
  ActiveSessionInfo,
  AdminArenaProfileBrief,
  AdminAuditLogItem,
  AdminBotsSummary,
  AdminOverviewPayload,
  AnnouncementAudience,
  AnnouncementSeverity,
  AuditLogCategory,
  EmailAccent,
  EmailLogItem,
  ManagedSiteModuleKey,
  ModuleAccessLevel,
  PublicSiteRuntimeConfig,
  SiteAdminConfig,
  SiteAnnouncement,
} from "../src/lib/adminTypes";
import type { Timeframe } from "../src/quant/types";

const ADMIN_OWNER_ID = "global_site_admin_v1";
const ADMIN_SUBCOLLECTION = "site_admin";
const DOC_SITE_CONFIG = "site_config_v1";
const DOC_EMAIL_LOGS = "email_logs_v1";
const DOC_ANNOUNCEMENTS = "announcements_v1";
const DOC_AUDIT_LOGS = "audit_logs_v1";

const MAX_EMAIL_LOGS = 100;
const MAX_ANNOUNCEMENTS = 50;
const MAX_AUDIT_LOGS = 150;

const VALID_MODULES: ManagedSiteModuleKey[] = [
  "overview",
  "aat",
  "fvg",
  "mirza",
  "arena",
  "ai_history",
  "smc_macro",
  "research",
  "gemini_briefing",
];

const VALID_ACCESS_LEVELS: ModuleAccessLevel[] = ["enabled", "admin_only", "disabled"];
const VALID_SEVERITIES: AnnouncementSeverity[] = ["info", "success", "warning", "critical"];
const VALID_AUDIENCES: AnnouncementAudience[] = ["all", "members", "admins"];
const VALID_ACCENTS: EmailAccent[] = ["emerald", "rose", "amber", "sky"];

export function createDefaultSiteAdminConfig(): SiteAdminConfig {
  return {
    version: 1,
    updatedAtUtc: new Date().toISOString(),
    updatedBy: "system",
    branding: {
      siteNameFa: "رادار مارکت",
      siteNameEn: "Radar Market",
      subtitleFa: "ترمینال پژوهشی و شبیه‌سازی هوشمند بازارهای مالی",
      subtitleEn: "Quantitative Market Structure & Autonomous AI Simulation Terminal",
      welcomeBannerFa:
        "راهنمای سریع رادار مارکت: «نمای کلی» قیمت، نمودار و تصمیم ساده را نشان می‌دهد · «ربات مجازی» شبیه‌سازی مستقل اسپات است · «آرنا» رقابت موازی بات‌های هوشمند در ۳ بازار طلا، کریپتو و فارکس است.",
      welcomeBannerEn:
        "Quick guide: Overview shows price, chart & verdict · AAT Bot runs paper spot simulation · Arena runs parallel 8-bot AI competitions across Gold, Crypto & Forex.",
      defaultLang: "fa",
      defaultUiMode: "simple",
    },
    maintenance: {
      enabled: false,
      titleFa: "سایت در حالت بروزرسانی و نگهداری قرار دارد",
      titleEn: "Platform Under Scheduled Maintenance",
      messageFa:
        "تیم مدیریت در حال بروزرسانی سرویس‌ها و مدل‌های هوش مصنوعی است. لطفاً دقایقی دیگر مجدداً تلاش کنید.",
      messageEn:
        "Administrators are currently updating market engines and AI models. Please check back shortly.",
      allowAdminsBypass: true,
    },
    modules: {
      overview: "enabled",
      aat: "enabled",
      fvg: "enabled",
      mirza: "enabled",
      arena: "enabled",
      ai_history: "enabled",
      smc_macro: "enabled",
      research: "enabled",
      gemini_briefing: "enabled",
    },
    marketDefaults: {
      defaultSymbols: ["XAUUSD", "PAXGUSDT", "XAUTUSDT"],
      primaryVenue: "binance",
      defaultTimeframeProfile: "swing",
      defaultScanIntervalSec: 900,
      defaultDataMode: "live",
      allowDemoModeSwitch: true,
    },
    security: {
      requireAdminApprovalForMembers: true,
      allowNewUserLogins: true,
      sessionTtlDays: 7,
    },
    email: {
      masterEnabled: true,
      fromNameOverride: "",
      notifyEmailOverride: "",
      categories: {
        admin_login_notice: false,
        user_otp: true,
        arena_alert: false,
        fvg_signal: false,
        admin_broadcast: true,
      },
      templates: {
        admin_login_notice: {
          subjectTemplate: "[Market Radar] New Login Approval Request: {{username}}",
          heading: "Market Radar — تایید ورود در پنل ادمین",
          footerNote:
            "در صورت باز نشدن دکمه، مستقیماً وارد پنل مدیریت Market Radar شوید و از بخش مدیریت کاربران اقدام کنید.",
          enabled: false,
        },
        user_otp: {
          subjectTemplate: "Your Market Radar Access Code: {{otpCode}}",
          heading: "Market Radar Terminal",
          footerNote:
            "If you did not attempt to sign in to Market Radar, please notify your administrator immediately.",
          enabled: true,
        },
        arena_alert: {
          subjectTemplate: "[Market Radar Arena] {{title}}",
          heading: "Market Radar AI Trading Arena",
          footerNote:
            "Market Radar AI Trading Arena (simulation on real market prices — not financial advice).",
          enabled: false,
        },
        fvg_signal: {
          subjectTemplate: "[Market Radar FVG] {{title}}",
          heading: "Market Radar FVG Bot Alert",
          footerNote:
            "Market Radar 24/7 FVG Simulation Signal (read-only research alert — not financial advice).",
          enabled: false,
        },
        admin_broadcast: {
          subjectTemplate: "[Market Radar] {{subject}}",
          heading: "اطلاعیه مدیریت رادار مارکت",
          footerNote: "ارسال‌شده از طریق مرکز مدیریت کل سایت رادار مارکت.",
          enabled: true,
        },
      },
    },
    notifications: {
      globalInAppEnabled: true,
      defaultSoundEnabled: true,
      defaultMinTier: "TIER_1_AND_2",
      defaultSessionFilter: "ALL_HOURS",
      defaultBearishReversalOverride: true,
      defaultCooldownMinutes: 30,
      emailAlertsEnabled: false,
      telegramAlertsEnabled: false,
      arenaMilestoneAlerts: true,
      fvgHighConfAlerts: true,
      fvgMinConfidencePct: 75,
    },
  };
}

function clampStr(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return trimmed.slice(0, maxLen);
}

function sanitizeSiteAdminConfig(
  incoming: unknown,
  current: SiteAdminConfig,
  actor: string
): SiteAdminConfig {
  const base = createDefaultSiteAdminConfig();
  const obj = incoming && typeof incoming === "object" ? (incoming as Record<string, unknown>) : {};
  const b = (obj.branding && typeof obj.branding === "object" ? obj.branding : {}) as Record<string, unknown>;
  const m = (obj.maintenance && typeof obj.maintenance === "object" ? obj.maintenance : {}) as Record<string, unknown>;
  const mods = (obj.modules && typeof obj.modules === "object" ? obj.modules : {}) as Record<string, unknown>;
  const md = (obj.marketDefaults && typeof obj.marketDefaults === "object" ? obj.marketDefaults : {}) as Record<string, unknown>;
  const sec = (obj.security && typeof obj.security === "object" ? obj.security : {}) as Record<string, unknown>;
  const em = (obj.email && typeof obj.email === "object" ? obj.email : {}) as Record<string, unknown>;
  const emCat = (em.categories && typeof em.categories === "object" ? em.categories : {}) as Record<string, unknown>;
  const emTpl = (em.templates && typeof em.templates === "object" ? em.templates : {}) as Record<string, unknown>;
  const notif = (obj.notifications && typeof obj.notifications === "object" ? obj.notifications : {}) as Record<string, unknown>;

  const nextModules = { ...current.modules };
  for (const key of VALID_MODULES) {
    const val = mods[key];
    if (typeof val === "string" && VALID_ACCESS_LEVELS.includes(val as ModuleAccessLevel)) {
      nextModules[key] = val as ModuleAccessLevel;
    }
  }
  // Never allow disabling overview completely for admins; keep overview at least admin_only if disabled
  if (nextModules.overview === "disabled") {
    nextModules.overview = "admin_only";
  }

  let nextSymbols = current.marketDefaults.defaultSymbols;
  if (Array.isArray(md.defaultSymbols)) {
    const cleaned = Array.from(
      new Set(
        md.defaultSymbols
          .map((s) => String(s || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, ""))
          .filter((s) => s.length >= 4 && s.length <= 16)
      )
    ).slice(0, 12);
    if (cleaned.length > 0) nextSymbols = cleaned;
  }

  const sanitizeTemplate = (
    key: keyof SiteAdminConfig["email"]["templates"]
  ) => {
    const raw = (emTpl[key] && typeof emTpl[key] === "object" ? emTpl[key] : {}) as Record<string, unknown>;
    const prev = current.email.templates[key] ?? base.email.templates[key];
    return {
      subjectTemplate: clampStr(raw.subjectTemplate, prev.subjectTemplate, 160) || prev.subjectTemplate,
      heading: clampStr(raw.heading, prev.heading, 140) || prev.heading,
      footerNote: clampStr(raw.footerNote, prev.footerNote, 320),
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : prev.enabled,
    };
  };

  const notifyEmailRaw = typeof em.notifyEmailOverride === "string" ? em.notifyEmailOverride.trim().toLowerCase() : current.email.notifyEmailOverride;
  const safeNotifyEmail = notifyEmailRaw === "" || isValidEmail(notifyEmailRaw) ? notifyEmailRaw : current.email.notifyEmailOverride;

  const rawScanSec = Number(md.defaultScanIntervalSec);
  const scanIntervalSec = [300, 900, 1800, 3600].includes(rawScanSec)
    ? rawScanSec
    : current.marketDefaults.defaultScanIntervalSec;

  const rawCooldown = Number(notif.defaultCooldownMinutes);
  const cooldownMinutes =
    Number.isFinite(rawCooldown) && rawCooldown >= 1 && rawCooldown <= 240
      ? Math.round(rawCooldown)
      : current.notifications.defaultCooldownMinutes;

  const rawFvgConf = Number(notif.fvgMinConfidencePct);
  const fvgMinConfidencePct =
    Number.isFinite(rawFvgConf) && rawFvgConf >= 50 && rawFvgConf <= 95
      ? Math.round(rawFvgConf)
      : current.notifications.fvgMinConfidencePct;

  const rawSessionDays = Number(sec.sessionTtlDays);
  const sessionTtlDays =
    Number.isFinite(rawSessionDays) && rawSessionDays >= 1 && rawSessionDays <= 30
      ? Math.round(rawSessionDays)
      : current.security.sessionTtlDays;

  return {
    version: current.version + 1,
    updatedAtUtc: new Date().toISOString(),
    updatedBy: actor,
    branding: {
      siteNameFa: clampStr(b.siteNameFa, current.branding.siteNameFa, 60) || base.branding.siteNameFa,
      siteNameEn: clampStr(b.siteNameEn, current.branding.siteNameEn, 60) || base.branding.siteNameEn,
      subtitleFa: clampStr(b.subtitleFa, current.branding.subtitleFa, 140),
      subtitleEn: clampStr(b.subtitleEn, current.branding.subtitleEn, 140),
      welcomeBannerFa: clampStr(b.welcomeBannerFa, current.branding.welcomeBannerFa, 420),
      welcomeBannerEn: clampStr(b.welcomeBannerEn, current.branding.welcomeBannerEn, 420),
      defaultLang: b.defaultLang === "en" || b.defaultLang === "fa" ? b.defaultLang : current.branding.defaultLang,
      defaultUiMode:
        b.defaultUiMode === "simple" || b.defaultUiMode === "advanced"
          ? b.defaultUiMode
          : current.branding.defaultUiMode,
    },
    maintenance: {
      enabled: typeof m.enabled === "boolean" ? m.enabled : current.maintenance.enabled,
      titleFa: clampStr(m.titleFa, current.maintenance.titleFa, 120) || base.maintenance.titleFa,
      titleEn: clampStr(m.titleEn, current.maintenance.titleEn, 120) || base.maintenance.titleEn,
      messageFa: clampStr(m.messageFa, current.maintenance.messageFa, 500),
      messageEn: clampStr(m.messageEn, current.maintenance.messageEn, 500),
      allowAdminsBypass:
        typeof m.allowAdminsBypass === "boolean" ? m.allowAdminsBypass : true,
    },
    modules: nextModules,
    marketDefaults: {
      defaultSymbols: nextSymbols,
      primaryVenue:
        md.primaryVenue === "binance" || md.primaryVenue === "bybit"
          ? md.primaryVenue
          : current.marketDefaults.primaryVenue,
      defaultTimeframeProfile:
        md.defaultTimeframeProfile === "swing" ||
        md.defaultTimeframeProfile === "intraday" ||
        md.defaultTimeframeProfile === "position"
          ? md.defaultTimeframeProfile
          : current.marketDefaults.defaultTimeframeProfile,
      defaultScanIntervalSec: scanIntervalSec,
      defaultDataMode:
        md.defaultDataMode === "live" || md.defaultDataMode === "demo"
          ? md.defaultDataMode
          : current.marketDefaults.defaultDataMode,
      allowDemoModeSwitch:
        typeof md.allowDemoModeSwitch === "boolean"
          ? md.allowDemoModeSwitch
          : current.marketDefaults.allowDemoModeSwitch,
    },
    security: {
      requireAdminApprovalForMembers:
        typeof sec.requireAdminApprovalForMembers === "boolean"
          ? sec.requireAdminApprovalForMembers
          : current.security.requireAdminApprovalForMembers,
      allowNewUserLogins:
        typeof sec.allowNewUserLogins === "boolean"
          ? sec.allowNewUserLogins
          : current.security.allowNewUserLogins,
      sessionTtlDays,
    },
    email: {
      masterEnabled: typeof em.masterEnabled === "boolean" ? em.masterEnabled : current.email.masterEnabled,
      fromNameOverride: clampStr(em.fromNameOverride, current.email.fromNameOverride, 80),
      notifyEmailOverride: safeNotifyEmail,
      categories: {
        admin_login_notice:
          typeof emCat.admin_login_notice === "boolean"
            ? emCat.admin_login_notice
            : current.email.categories.admin_login_notice,
        user_otp:
          typeof emCat.user_otp === "boolean"
            ? emCat.user_otp
            : current.email.categories.user_otp,
        arena_alert:
          typeof emCat.arena_alert === "boolean"
            ? emCat.arena_alert
            : current.email.categories.arena_alert,
        fvg_signal:
          typeof emCat.fvg_signal === "boolean"
            ? emCat.fvg_signal
            : current.email.categories.fvg_signal,
        admin_broadcast:
          typeof emCat.admin_broadcast === "boolean"
            ? emCat.admin_broadcast
            : current.email.categories.admin_broadcast,
      },
      templates: {
        admin_login_notice: sanitizeTemplate("admin_login_notice"),
        user_otp: sanitizeTemplate("user_otp"),
        arena_alert: sanitizeTemplate("arena_alert"),
        fvg_signal: sanitizeTemplate("fvg_signal"),
        admin_broadcast: sanitizeTemplate("admin_broadcast"),
      },
    },
    notifications: {
      globalInAppEnabled:
        typeof notif.globalInAppEnabled === "boolean"
          ? notif.globalInAppEnabled
          : current.notifications.globalInAppEnabled,
      defaultSoundEnabled:
        typeof notif.defaultSoundEnabled === "boolean"
          ? notif.defaultSoundEnabled
          : current.notifications.defaultSoundEnabled,
      defaultMinTier:
        notif.defaultMinTier === "TIER_1_ONLY" || notif.defaultMinTier === "TIER_1_AND_2"
          ? notif.defaultMinTier
          : current.notifications.defaultMinTier,
      defaultSessionFilter:
        notif.defaultSessionFilter === "LONDON_NY_ONLY" || notif.defaultSessionFilter === "ALL_HOURS"
          ? notif.defaultSessionFilter
          : current.notifications.defaultSessionFilter,
      defaultBearishReversalOverride:
        typeof notif.defaultBearishReversalOverride === "boolean"
          ? notif.defaultBearishReversalOverride
          : current.notifications.defaultBearishReversalOverride,
      defaultCooldownMinutes: cooldownMinutes,
      emailAlertsEnabled:
        typeof notif.emailAlertsEnabled === "boolean"
          ? notif.emailAlertsEnabled
          : current.notifications.emailAlertsEnabled,
      telegramAlertsEnabled:
        typeof notif.telegramAlertsEnabled === "boolean"
          ? notif.telegramAlertsEnabled
          : current.notifications.telegramAlertsEnabled,
      arenaMilestoneAlerts:
        typeof notif.arenaMilestoneAlerts === "boolean"
          ? notif.arenaMilestoneAlerts
          : current.notifications.arenaMilestoneAlerts,
      fvgHighConfAlerts:
        typeof notif.fvgHighConfAlerts === "boolean"
          ? notif.fvgHighConfAlerts
          : current.notifications.fvgHighConfAlerts,
      fvgMinConfidencePct,
    },
  };
}

export class AdminControlService {
  private hydrated = false;
  private config: SiteAdminConfig = createDefaultSiteAdminConfig();
  private emailLogs: EmailLogItem[] = [];
  private announcements: SiteAnnouncement[] = [];
  private auditLogs: AdminAuditLogItem[] = [];
  private persistTimer: NodeJS.Timeout | null = null;
  private dirtyDocs = new Set<string>();

  constructor(
    private readonly deps: {
      store: AuthAndSyncStore;
      authGate: AuthMiddlewareBundle;
      arenaService: ArenaService;
      aatService: AatService;
      fvgService: FvgBotService;
      marketBrainService: MarketBrainService;
      checkpointCoordinator: ServerCheckpointCoordinator;
    }
  ) {
    // Wire live email runtime settings & delivery recorder immediately
    setEmailRuntimeConfigProvider(() => ({
      ...this.config.email,
      categories: {
        ...this.config.email.categories,
        arena_alert:
          this.config.email.categories.arena_alert &&
          this.config.notifications.emailAlertsEnabled,
        fvg_signal:
          this.config.email.categories.fvg_signal &&
          this.config.notifications.emailAlertsEnabled,
      },
    }));
    setEmailDeliveryRecorder((entry) => {
      const item: EmailLogItem = {
        id: `eml_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
        timestampUtc: new Date().toISOString(),
        ...entry,
      };
      this.emailLogs = [item, ...this.emailLogs].slice(0, MAX_EMAIL_LOGS);
      this.schedulePersist(DOC_EMAIL_LOGS);
    });

    // Wire auth audit events into our persistent Admin Audit Log
    this.deps.authGate.setAuditHook((evt) => {
      this.recordAudit(evt.actor, evt.category, evt.action, evt.target, evt.summary);
    });
  }

  public async ensureHydrated(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;
    try {
      const [cfgDoc, logsDoc, annDoc, auditDoc] = await Promise.all([
        this.deps.store.getUserSubDoc(ADMIN_OWNER_ID, ADMIN_SUBCOLLECTION, DOC_SITE_CONFIG),
        this.deps.store.getUserSubDoc(ADMIN_OWNER_ID, ADMIN_SUBCOLLECTION, DOC_EMAIL_LOGS),
        this.deps.store.getUserSubDoc(ADMIN_OWNER_ID, ADMIN_SUBCOLLECTION, DOC_ANNOUNCEMENTS),
        this.deps.store.getUserSubDoc(ADMIN_OWNER_ID, ADMIN_SUBCOLLECTION, DOC_AUDIT_LOGS),
      ]);

      if (cfgDoc && typeof cfgDoc === "object") {
        const rawDoc = cfgDoc as Record<string, unknown>;
        const hydrated = sanitizeSiteAdminConfig(
          cfgDoc,
          createDefaultSiteAdminConfig(),
          String(rawDoc.updatedBy || "system")
        );
        // One-time migration for configs created before automated emails became strictly opt-in
        if (rawDoc.emailOptInMigrated !== true) {
          hydrated.email.categories.arena_alert = false;
          hydrated.email.categories.fvg_signal = false;
          hydrated.email.categories.admin_login_notice = false;
          hydrated.email.templates.arena_alert.enabled = false;
          hydrated.email.templates.fvg_signal.enabled = false;
          hydrated.email.templates.admin_login_notice.enabled = false;
          hydrated.notifications.emailAlertsEnabled = false;
          this.schedulePersist(DOC_SITE_CONFIG);
        }
        this.config = hydrated;
      }
      if (logsDoc && Array.isArray(logsDoc.items)) {
        this.emailLogs = (logsDoc.items as EmailLogItem[]).slice(0, MAX_EMAIL_LOGS);
      }
      if (annDoc && Array.isArray(annDoc.items)) {
        this.announcements = (annDoc.items as SiteAnnouncement[]).slice(0, MAX_ANNOUNCEMENTS);
      }
      if (auditDoc && Array.isArray(auditDoc.items)) {
        this.auditLogs = (auditDoc.items as AdminAuditLogItem[]).slice(0, MAX_AUDIT_LOGS);
      }
    } catch {
      // Keep clean defaults if first boot or storage hiccup
    }
  }

  private schedulePersist(docId: string): void {
    this.dirtyDocs.add(docId);
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flushAdminDocs();
    }, 600);
    if (typeof this.persistTimer.unref === "function") {
      this.persistTimer.unref();
    }
  }

  private async persistDocNow(docId: string): Promise<void> {
    this.dirtyDocs.delete(docId);
    if (docId === DOC_SITE_CONFIG) {
      await this.deps.store.setUserSubDoc(
        ADMIN_OWNER_ID,
        ADMIN_SUBCOLLECTION,
        DOC_SITE_CONFIG,
        {
          ...(this.config as unknown as Record<string, unknown>),
          emailOptInMigrated: true,
        }
      );
    } else if (docId === DOC_EMAIL_LOGS) {
      await this.deps.store.setUserSubDoc(
        ADMIN_OWNER_ID,
        ADMIN_SUBCOLLECTION,
        DOC_EMAIL_LOGS,
        { items: this.emailLogs.slice(0, MAX_EMAIL_LOGS) }
      );
    } else if (docId === DOC_ANNOUNCEMENTS) {
      await this.deps.store.setUserSubDoc(
        ADMIN_OWNER_ID,
        ADMIN_SUBCOLLECTION,
        DOC_ANNOUNCEMENTS,
        { items: this.announcements.slice(0, MAX_ANNOUNCEMENTS) }
      );
    } else if (docId === DOC_AUDIT_LOGS) {
      await this.deps.store.setUserSubDoc(
        ADMIN_OWNER_ID,
        ADMIN_SUBCOLLECTION,
        DOC_AUDIT_LOGS,
        { items: this.auditLogs.slice(0, MAX_AUDIT_LOGS) }
      );
    }
  }

  public async flushAdminDocs(): Promise<void> {
    const ids = Array.from(this.dirtyDocs);
    for (const id of ids) {
      await this.persistDocNow(id).catch(() => {});
    }
  }

  public getSiteConfigSync(): SiteAdminConfig {
    return this.config;
  }

  public isModuleAccessible(moduleKey: ManagedSiteModuleKey, role: "admin" | "member"): boolean {
    const level = this.config.modules[moduleKey] ?? "enabled";
    if (level === "enabled") return true;
    if (level === "admin_only") return role === "admin";
    return false;
  }

  public recordAudit(
    actor: string,
    category: AuditLogCategory,
    action: string,
    target: string,
    summary: string
  ): void {
    const item: AdminAuditLogItem = {
      id: `aud_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      timestampUtc: new Date().toISOString(),
      actor: actor || "admin",
      category,
      action,
      target: String(target || "").slice(0, 120),
      summary: String(summary || "").slice(0, 280),
    };
    this.auditLogs = [item, ...this.auditLogs].slice(0, MAX_AUDIT_LOGS);
    this.schedulePersist(DOC_AUDIT_LOGS);
  }

  public async getPublicRuntimeConfig(role: "admin" | "member"): Promise<PublicSiteRuntimeConfig> {
    await this.ensureHydrated();
    const nowMs = Date.now();
    const visibleAnnouncements = this.announcements.filter((a) => {
      if (!a.active) return false;
      if (a.expiresAtUtc && Date.parse(a.expiresAtUtc) <= nowMs) return false;
      if (a.audience === "all") return true;
      if (a.audience === "admins") return role === "admin";
      if (a.audience === "members") return role === "member";
      return false;
    });

    return {
      branding: this.config.branding,
      maintenance: this.config.maintenance,
      modules: this.config.modules,
      marketDefaults: this.config.marketDefaults,
      notifications: {
        globalInAppEnabled: this.config.notifications.globalInAppEnabled,
        defaultSoundEnabled: this.config.notifications.defaultSoundEnabled,
        defaultMinTier: this.config.notifications.defaultMinTier,
        defaultSessionFilter: this.config.notifications.defaultSessionFilter,
        defaultBearishReversalOverride: this.config.notifications.defaultBearishReversalOverride,
        defaultCooldownMinutes: this.config.notifications.defaultCooldownMinutes,
      },
      announcements: visibleAnnouncements,
      updatedAtUtc: this.config.updatedAtUtc,
    };
  }

  public async updateSiteConfig(incoming: unknown, actor: string): Promise<SiteAdminConfig> {
    await this.ensureHydrated();
    this.config = sanitizeSiteAdminConfig(incoming, this.config, actor);
    await this.persistDocNow(DOC_SITE_CONFIG);
    this.recordAudit(
      actor,
      "site_config",
      "update_site_config",
      "global",
      `Updated site configuration (v${this.config.version}, maintenance=${this.config.maintenance.enabled}, emailMaster=${this.config.email.masterEnabled})`
    );
    return this.config;
  }

  public async resetSiteConfig(actor: string): Promise<SiteAdminConfig> {
    await this.ensureHydrated();
    this.config = createDefaultSiteAdminConfig();
    this.config.updatedBy = actor;
    await this.persistDocNow(DOC_SITE_CONFIG);
    this.recordAudit(actor, "site_config", "reset_site_config", "global", "Reset all site settings to factory defaults");
    return this.config;
  }

  public async buildBotsSummary(): Promise<AdminBotsSummary> {
    const [profiles, brainsList] = await Promise.all([
      this.deps.arenaService.listProfilesOverview().catch(() => []),
      this.deps.marketBrainService.listSummaries().catch(() => ({
        summaries: [],
        busyScopes: [],
        storageBackend: "unknown",
      })),
    ]);

    const arenaProfiles: AdminArenaProfileBrief[] = await Promise.all(
      ARENA_PROFILE_IDS.map(async (pid) => {
        const meta = ARENA_PROFILES[pid];
        const ov = profiles.find((p) => p.profileId === pid);
        const fullState = await this.deps.arenaService.getStatePayload(pid).catch(() => null);
        return {
          profileId: pid,
          labelFa: meta.labelFa,
          labelEn: meta.labelEn,
          paused: !(fullState?.config.enabled ?? ov?.enabled ?? true),
          generation: fullState?.generation ?? ov?.generation ?? 1,
          botCount: fullState?.agents.length ?? 8,
          totalEquityUsd: fullState
            ? fullState.agents.reduce((sum, a) => sum + (Number(a.equityUsd) || 0), 0)
            : ov?.championEquityUsd ?? 0,
          startingEquityUsd: fullState?.config.initialCapitalUsd ?? 10000,
          avgWinRatePct:
            fullState && fullState.agents.length > 0
              ? fullState.agents.reduce((sum, a) => sum + (Number(a.winRatePct) || 0), 0) /
                fullState.agents.length
              : 0,
          topBotName: ov?.championName ?? "—",
          topBotReturnPct: ov?.championReturnPct ?? 0,
          lastTickAtUtc: fullState?.lastTickAtUtc ?? ov?.lastTickAtUtc ?? null,
          tickIntervalMinutes: Math.max(
            1,
            Math.round((fullState?.config.tickCooldownSec ?? 300) / 60)
          ),
          autoEvolve: (fullState?.config.generationMaxTrades ?? 35) > 0,
          emailAlertsEnabled: Boolean(fullState?.config.alerts?.emailEnabled),
        };
      })
    );

    const aatIds = this.deps.aatService.getConfiguredSchedulerAccountIds();
    const primaryAatId = aatIds[0] || "master-env";
    const aatStatus = await this.deps.aatService.getStatusPayload(primaryAatId).catch(() => null);

    const fvgIds = this.deps.fvgService.getConfiguredSchedulerAccountIds();
    const primaryFvgId = fvgIds[0] || "master-env";
    const fvgState = await this.deps.fvgService.getStatePayload(primaryFvgId).catch(() => null);

    return {
      arenaProfiles,
      aat: {
        activeAccounts: aatIds.length,
        dirtyAccounts: this.deps.aatService.getDirtyAccountIds().length,
        primaryPaused: Boolean(aatStatus?.agentPaused),
        primaryKillSwitch:
          Boolean(aatStatus?.account?.killSwitchTriggered) ||
          this.deps.aatService.getGlobalKillSwitchState().engaged,
        primaryEquityUsd: aatStatus?.account?.totalEquityUsd ?? 0,
        primaryOpenPositions: (aatStatus?.positions ?? []).filter((p) => p.quantity > 0).length,
        primaryLastCycleUtc: aatStatus?.lastCycleAtUtc ?? null,
      },
      fvg: {
        activeAccounts: fvgIds.length,
        dirtyAccounts: this.deps.fvgService.getDirtyAccountIds().length,
        primaryEnabled: Boolean(fvgState?.config?.enabled),
        primaryOpenTrades: (fvgState?.paperTrades ?? []).filter((t) => t.status === "OPEN").length,
        primarySymbols: fvgState?.watchlistSymbols ?? [],
        primaryLastScanUtc: fvgState?.lastTickAtUtc ?? null,
      },
      brains: {
        totalSpecialists: brainsList.summaries.length,
        busyScopes: brainsList.busyScopes,
        topSpecialists: brainsList.summaries.slice(0, 20).map((s) => ({
          scopeKey: s.scopeKey,
          symbol: s.symbol,
          timeframe: s.timeframe,
          modelVersion: s.modelVersion,
          oosWinRatePct: s.oosMetrics.winRatePct,
          oosProfitFactor: s.oosMetrics.profitFactor,
          compositeScore: s.oosMetrics.compositeScore,
          lossPatternsCount: s.lossLessonsCount ?? 0,
          trainedAtUtc: s.promotedAtUtc,
        })),
      },
    };
  }

  public async buildOverview(): Promise<AdminOverviewPayload> {
    await this.ensureHydrated();
    const [users, pendingLogins, sessions, lockouts, storageStatus, bots] = await Promise.all([
      this.deps.store.listUsers().catch(() => []),
      this.deps.store.listPendingLoginRequests().catch(() => []),
      this.deps.authGate.listActiveSessions().catch(() => []),
      this.deps.store.listLockouts().catch(() => []),
      this.deps.store.getStatus().catch(() => ({
        storageBackend: "local-fallback",
        storageNotice: null,
      })),
      this.buildBotsSummary(),
    ]);

    const smtp = getSmtpStatus();
    const checkpoint = this.deps.checkpointCoordinator.getStatus();
    const memUsage = process.memoryUsage();
    const since24h = Date.now() - 24 * 60 * 60 * 1000;
    const emailsSent24h = this.emailLogs.filter(
      (e) => e.status === "sent" && Date.parse(e.timestampUtc) >= since24h
    ).length;
    const emailsFailed24h = this.emailLogs.filter(
      (e) => e.status === "failed" && Date.parse(e.timestampUtc) >= since24h
    ).length;

    const nowMs = Date.now();
    const activeAnnouncements = this.announcements.filter(
      (a) => a.active && (!a.expiresAtUtc || Date.parse(a.expiresAtUtc) > nowMs)
    ).length;
    const activeLockouts = lockouts.filter(
      (l) => getLockoutRetryAfterSeconds(l.record) > 0 || l.record.failures > 0
    ).length;

    return {
      server: {
        uptimeSec: Math.floor(process.uptime()),
        nodeVersion: process.version,
        memoryRssMb: Math.round((memUsage.rss / (1024 * 1024)) * 10) / 10,
        memoryHeapUsedMb: Math.round((memUsage.heapUsed / (1024 * 1024)) * 10) / 10,
        envMode: process.env.NODE_ENV || "development",
        forexWeekend: isForexWeekendUtc(),
        timestampUtc: new Date().toISOString(),
      },
      storage: {
        backend: storageStatus.storageBackend,
        notice: storageStatus.storageNotice ?? null,
        writeGuard: checkpoint.writeGuard
          ? {
              dayUtc: checkpoint.writeGuard.dayUtc,
              dailyWrites: checkpoint.writeGuard.dailyWrites,
              dailyCheckpointWrites: checkpoint.writeGuard.dailyCheckpointWrites,
              dailyHardLimit: checkpoint.writeGuard.dailyHardLimit,
              dailyCheckpointLimit: checkpoint.writeGuard.dailyCheckpointLimit,
              minuteWrites: checkpoint.writeGuard.minuteWrites,
              minuteBurstLimit: checkpoint.writeGuard.minuteBurstLimit,
              throttledCount: checkpoint.writeGuard.throttledCount,
              lastWriteAtUtc: checkpoint.writeGuard.lastWriteAtUtc,
            }
          : null,
        checkpoint: {
          intervalMs: checkpoint.intervalMs,
          lastFlushAtUtc: checkpoint.lastFlushAtUtc,
          inFlight: checkpoint.inFlight,
          totalFlushes: checkpoint.totalFlushes,
          isDirty: checkpoint.isDirty,
          dirtyCounts: checkpoint.dirtyCounts,
        },
      },
      integrations: {
        smtpConfigured: smtp.configured,
        smtpHost: smtp.host,
        smtpPort: smtp.port,
        smtpFrom: smtp.from,
        adminEmailConfigured: smtp.adminEmailConfigured,
        telegramConfigured: Boolean(
          process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim()
        ),
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      },
      counts: {
        totalUsers: users.length,
        activeUsers: users.filter((u) => u.active).length,
        adminUsers: users.filter((u) => u.role === "admin").length,
        pendingLogins: pendingLogins.filter((p) => !p.approved && !p.rejected).length,
        activeSessions: sessions.length,
        activeLockouts,
        emailsSent24h,
        emailsFailed24h,
        activeAnnouncements,
        auditEvents: this.auditLogs.length,
      },
      maintenanceEnabled: this.config.maintenance.enabled,
      bots,
    };
  }

  public async sendTelegramMessage(text: string): Promise<{ ok: boolean; error?: string }> {
    const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
    const tgChatId = process.env.TELEGRAM_CHAT_ID?.trim() || "";
    if (!tgToken || !tgChatId) {
      return { ok: false, error: "Telegram secrets (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID) are not configured." };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: tgChatId,
          text: text.slice(0, 3500),
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const bodyTxt = await res.text().catch(() => "");
        return { ok: false, error: `Telegram API HTTP ${res.status}: ${bodyTxt.slice(0, 120)}` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  public registerRoutes(app: Express): void {
    const { requireFullAuth, requireAdmin, requireCsrfOrigin } = this.deps.authGate;

    const getActor = (req: Request): { username: string; sid: string; role: "admin" | "member" } => {
      const s = (req as Request & { authSession?: ServerSessionRecord }).authSession;
      return {
        username: s?.user?.username || "admin",
        sid: s?.sid || "",
        role: s?.user?.role === "admin" ? "admin" : "member",
      };
    };

    /* ----------- Authenticated Public Site Runtime Config (All Users) ----------- */
    app.get("/api/site/runtime-config", requireFullAuth, async (req: Request, res: Response) => {
      const actor = getActor(req);
      const runtime = await this.getPublicRuntimeConfig(actor.role);
      res.json({ ok: true, runtime });
    });

    /* ------------------------- Admin Overview & Config -------------------------- */
    app.get("/api/admin/overview", requireAdmin, async (_req: Request, res: Response) => {
      try {
        const overview = await this.buildOverview();
        res.json({ ok: true, overview });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to load admin overview.",
        });
      }
    });

    app.get("/api/admin/site-config", requireAdmin, async (_req: Request, res: Response) => {
      await this.ensureHydrated();
      res.json({ ok: true, config: this.config });
    });

    app.put(
      "/api/admin/site-config",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        try {
          const actor = getActor(req);
          const updated = await this.updateSiteConfig(req.body, actor.username);
          res.json({ ok: true, config: updated });
        } catch (err) {
          res.status(400).json({
            ok: false,
            error: err instanceof Error ? err.message : "Failed to save site config.",
          });
        }
      }
    );

    app.post(
      "/api/admin/site-config/reset",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        const actor = getActor(req);
        const reset = await this.resetSiteConfig(actor.username);
        res.json({ ok: true, config: reset });
      }
    );

    /* ---------------------------- Full Email Center ----------------------------- */
    app.get("/api/admin/emails/logs", requireAdmin, async (_req: Request, res: Response) => {
      await this.ensureHydrated();
      res.json({
        ok: true,
        logs: this.emailLogs,
        smtpStatus: getSmtpStatus(),
      });
    });

    app.delete(
      "/api/admin/emails/logs",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        await this.ensureHydrated();
        const actor = getActor(req);
        this.emailLogs = [];
        await this.persistDocNow(DOC_EMAIL_LOGS);
        this.recordAudit(actor.username, "email", "clear_email_logs", "all", "Cleared email delivery log history");
        res.json({ ok: true });
      }
    );

    app.post(
      "/api/admin/emails/send",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        await this.ensureHydrated();
        const actor = getActor(req);
        const body = (req.body ?? {}) as {
          targetMode?: unknown;
          customEmail?: unknown;
          userId?: unknown;
          subject?: unknown;
          title?: unknown;
          message?: unknown;
          accent?: unknown;
        };

        const targetMode = String(body.targetMode || "single");
        const subject = clampStr(body.subject, "", 160);
        const title = clampStr(body.title, subject, 140);
        const message = clampStr(body.message, "", 4000);
        const accent: EmailAccent = VALID_ACCENTS.includes(body.accent as EmailAccent)
          ? (body.accent as EmailAccent)
          : "amber";

        if (!subject || !message) {
          res.status(400).json({ ok: false, error: "Subject and message body are required." });
          return;
        }
        if (!isSmtpConfigured()) {
          res.status(503).json({
            ok: false,
            error: "Email transport (SMTP or Webhook) is not configured in server environment secrets.",
          });
          return;
        }

        const recipients = new Set<string>();
        if (targetMode === "single") {
          const em = typeof body.customEmail === "string" ? body.customEmail.trim().toLowerCase() : "";
          if (!isValidEmail(em)) {
            res.status(400).json({ ok: false, error: "Please provide a valid recipient email address." });
            return;
          }
          recipients.add(em);
        } else if (targetMode === "user") {
          const uid = typeof body.userId === "string" ? body.userId.trim() : "";
          const u = uid ? await this.deps.store.getUserById(uid) : null;
          if (!u || !isValidEmail(u.email)) {
            res.status(404).json({ ok: false, error: "Selected user or email not found." });
            return;
          }
          recipients.add(u.email.toLowerCase());
        } else {
          const allUsers = await this.deps.store.listUsers();
          for (const u of allUsers) {
            if (!u.active || !isValidEmail(u.email)) continue;
            if (targetMode === "all_users") recipients.add(u.email.toLowerCase());
            else if (targetMode === "all_members" && u.role === "member") recipients.add(u.email.toLowerCase());
            else if (targetMode === "all_admins" && u.role === "admin") recipients.add(u.email.toLowerCase());
          }
        }

        const list = Array.from(recipients).slice(0, 50);
        if (list.length === 0) {
          res.status(400).json({ ok: false, error: "No matching active recipient emails found." });
          return;
        }

        let sentCount = 0;
        let failedCount = 0;
        const errors: string[] = [];

        for (const to of list) {
          const result = await sendCustomAdminEmail({
            to,
            subject,
            title,
            body: message,
            accent,
            actor: actor.username,
          });
          if (result.ok) sentCount += 1;
          else {
            failedCount += 1;
            if (result.error) errors.push(`${to}: ${result.error}`);
          }
        }

        await this.persistDocNow(DOC_EMAIL_LOGS).catch(() => {});
        this.recordAudit(
          actor.username,
          "email",
          "send_custom_email",
          targetMode,
          `Sent email "${subject}" to ${sentCount}/${list.length} recipients (${failedCount} failed)`
        );

        res.json({
          ok: sentCount > 0,
          sentCount,
          failedCount,
          totalAttempted: list.length,
          errors: errors.slice(0, 5),
        });
      }
    );

    /* ---------------- Notifications, Announcements & Channels ----------------- */
    app.get("/api/admin/notifications", requireAdmin, async (_req: Request, res: Response) => {
      await this.ensureHydrated();
      res.json({
        ok: true,
        announcements: this.announcements,
        policy: this.config.notifications,
      });
    });

    app.post(
      "/api/admin/notifications",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        await this.ensureHydrated();
        const actor = getActor(req);
        const body = (req.body ?? {}) as {
          titleFa?: unknown;
          titleEn?: unknown;
          bodyFa?: unknown;
          bodyEn?: unknown;
          severity?: unknown;
          audience?: unknown;
          pinned?: unknown;
          active?: unknown;
          pushToNotificationCenter?: unknown;
          playSound?: unknown;
          expiresHours?: unknown;
          alsoSendEmail?: unknown;
          alsoSendTelegram?: unknown;
        };

        const titleFa = clampStr(body.titleFa, "", 140);
        const titleEn = clampStr(body.titleEn, titleFa, 140) || titleFa;
        const bodyFa = clampStr(body.bodyFa, "", 800);
        const bodyEn = clampStr(body.bodyEn, bodyFa, 800) || bodyFa;
        if (!titleFa && !titleEn) {
          res.status(400).json({ ok: false, error: "Notification title is required." });
          return;
        }
        if (!bodyFa && !bodyEn) {
          res.status(400).json({ ok: false, error: "Notification message body is required." });
          return;
        }

        const severity: AnnouncementSeverity = VALID_SEVERITIES.includes(
          body.severity as AnnouncementSeverity
        )
          ? (body.severity as AnnouncementSeverity)
          : "info";
        const audience: AnnouncementAudience = VALID_AUDIENCES.includes(
          body.audience as AnnouncementAudience
        )
          ? (body.audience as AnnouncementAudience)
          : "all";

        const expHours = Number(body.expiresHours);
        const expiresAtUtc =
          Number.isFinite(expHours) && expHours > 0 && expHours <= 24 * 90
            ? new Date(Date.now() + expHours * 3600_000).toISOString()
            : null;

        const item: SiteAnnouncement = {
          id: `ann_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
          titleFa: titleFa || titleEn,
          titleEn: titleEn || titleFa,
          bodyFa: bodyFa || bodyEn,
          bodyEn: bodyEn || bodyFa,
          severity,
          audience,
          pinned: body.pinned !== false,
          active: body.active !== false,
          pushToNotificationCenter: body.pushToNotificationCenter !== false,
          playSound: Boolean(body.playSound),
          createdAtUtc: new Date().toISOString(),
          expiresAtUtc,
          createdBy: actor.username,
        };

        this.announcements = [item, ...this.announcements].slice(0, MAX_ANNOUNCEMENTS);
        await this.persistDocNow(DOC_ANNOUNCEMENTS);

        let emailDispatchedCount = 0;
        if (body.alsoSendEmail === true && isSmtpConfigured()) {
          const allUsers = await this.deps.store.listUsers();
          const targets = allUsers
            .filter((u) => {
              if (!u.active || !isValidEmail(u.email)) return false;
              if (audience === "all") return true;
              if (audience === "admins") return u.role === "admin";
              return u.role === "member";
            })
            .slice(0, 40);
          const accentMap: Record<AnnouncementSeverity, EmailAccent> = {
            info: "sky",
            success: "emerald",
            warning: "amber",
            critical: "rose",
          };
          for (const u of targets) {
            const r = await sendCustomAdminEmail({
              to: u.email,
              subject: `[${this.config.branding.siteNameEn}] ${item.titleFa || item.titleEn}`,
              title: item.titleFa || item.titleEn,
              body: item.bodyFa || item.bodyEn,
              accent: accentMap[severity],
              actor: actor.username,
            });
            if (r.ok) emailDispatchedCount += 1;
          }
        }

        let telegramSent = false;
        if (body.alsoSendTelegram === true) {
          const tgRes = await this.sendTelegramMessage(
            `[${this.config.branding.siteNameFa}] ${item.titleFa}\n\n${item.bodyFa}`
          );
          telegramSent = tgRes.ok;
        }

        this.recordAudit(
          actor.username,
          "notifications",
          "create_announcement",
          item.id,
          `Published ${severity} notification "${item.titleFa}" to ${audience} (email=${emailDispatchedCount}, tg=${telegramSent})`
        );

        res.status(201).json({
          ok: true,
          announcement: item,
          emailDispatchedCount,
          telegramSent,
        });
      }
    );

    app.patch(
      "/api/admin/notifications/:id",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        await this.ensureHydrated();
        const actor = getActor(req);
        const id = String(req.params.id || "");
        const idx = this.announcements.findIndex((a) => a.id === id);
        if (idx === -1) {
          res.status(404).json({ ok: false, error: "Notification not found." });
          return;
        }
        const body = (req.body ?? {}) as Partial<SiteAnnouncement>;
        const cur = this.announcements[idx];
        const next: SiteAnnouncement = {
          ...cur,
          active: typeof body.active === "boolean" ? body.active : cur.active,
          pinned: typeof body.pinned === "boolean" ? body.pinned : cur.pinned,
          pushToNotificationCenter:
            typeof body.pushToNotificationCenter === "boolean"
              ? body.pushToNotificationCenter
              : cur.pushToNotificationCenter,
          severity: VALID_SEVERITIES.includes(body.severity as AnnouncementSeverity)
            ? (body.severity as AnnouncementSeverity)
            : cur.severity,
          audience: VALID_AUDIENCES.includes(body.audience as AnnouncementAudience)
            ? (body.audience as AnnouncementAudience)
            : cur.audience,
        };
        this.announcements[idx] = next;
        await this.persistDocNow(DOC_ANNOUNCEMENTS);
        this.recordAudit(
          actor.username,
          "notifications",
          "update_announcement",
          id,
          `Updated notification ${id} (active=${next.active}, pinned=${next.pinned})`
        );
        res.json({ ok: true, announcement: next });
      }
    );

    app.delete(
      "/api/admin/notifications/:id",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        await this.ensureHydrated();
        const actor = getActor(req);
        const id = String(req.params.id || "");
        const before = this.announcements.length;
        this.announcements = this.announcements.filter((a) => a.id !== id);
        if (this.announcements.length === before) {
          res.status(404).json({ ok: false, error: "Notification not found." });
          return;
        }
        await this.persistDocNow(DOC_ANNOUNCEMENTS);
        this.recordAudit(actor.username, "notifications", "delete_announcement", id, `Deleted notification ${id}`);
        res.json({ ok: true });
      }
    );

    app.post(
      "/api/admin/notifications/test-telegram",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        const actor = getActor(req);
        const msg =
          clampStr((req.body as { message?: unknown } | null)?.message, "", 400) ||
          `[${this.config.branding.siteNameFa}] تست اتصال تلگرام از پنل مدیریت کل سایت با موفقیت انجام شد.`;
        const result = await this.sendTelegramMessage(msg);
        this.recordAudit(
          actor.username,
          "notifications",
          "test_telegram",
          "telegram",
          `Telegram test ${result.ok ? "succeeded" : `failed (${result.error || "error"})`}`
        );
        res.json(result);
      }
    );

    /* --------------------- Active Sessions & Lockouts ----------------------- */
    app.get("/api/admin/sessions", requireAdmin, async (req: Request, res: Response) => {
      const actor = getActor(req);
      const raw = await this.deps.authGate.listActiveSessions();
      const sessions: ActiveSessionInfo[] = raw.map((s) => ({
        sid: s.sid,
        sidPrefix: s.sid.slice(0, 10),
        userId: s.user.userId,
        username: s.user.username,
        email: s.user.email,
        displayName: s.user.displayName,
        role: s.user.role,
        createdAtMs: s.createdAtMs,
        expiresAtMs: s.expiresAtMs,
        isCurrent: s.sid === actor.sid,
      }));
      res.json({ ok: true, sessions });
    });

    app.delete(
      "/api/admin/sessions/:sid",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        const actor = getActor(req);
        const sid = String(req.params.sid || "");
        if (!sid) {
          res.status(400).json({ ok: false, error: "Session ID required." });
          return;
        }
        if (sid === actor.sid) {
          res.status(400).json({ ok: false, error: "Cannot revoke your own active admin session." });
          return;
        }
        await this.deps.authGate.revokeSession(sid);
        this.recordAudit(actor.username, "security", "revoke_session", sid.slice(0, 12), `Revoked session ${sid.slice(0, 12)}...`);
        res.json({ ok: true });
      }
    );

    app.post(
      "/api/admin/sessions/revoke-others",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        const actor = getActor(req);
        const revoked = await this.deps.authGate.revokeOtherSessions(actor.sid);
        this.recordAudit(actor.username, "security", "revoke_other_sessions", "all_others", `Revoked ${revoked} other active sessions`);
        res.json({ ok: true, revoked });
      }
    );

    app.get("/api/admin/lockouts", requireAdmin, async (_req: Request, res: Response) => {
      const raw = await this.deps.store.listLockouts();
      const lockouts: ActiveLockoutInfo[] = raw.map((item) => ({
        keyHash: item.keyHash,
        failures: item.record.failures,
        lockoutLevel: item.record.lockoutLevel,
        lastFailureAtMs: item.record.lastFailureAtMs,
        lockedUntilMs: item.record.lockedUntilMs,
        retryAfterSec: getLockoutRetryAfterSeconds(item.record),
      }));
      res.json({ ok: true, lockouts });
    });

    app.delete(
      "/api/admin/lockouts/:keyHash",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        const actor = getActor(req);
        const keyHash = String(req.params.keyHash || "");
        await this.deps.store.clearLockout(keyHash);
        this.recordAudit(actor.username, "security", "clear_lockout", keyHash.slice(0, 14), `Cleared brute-force lockout ${keyHash.slice(0, 14)}`);
        res.json({ ok: true });
      }
    );

    app.post(
      "/api/admin/lockouts/clear-all",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        const actor = getActor(req);
        const cleared = await this.deps.store.clearAllLockouts();
        this.recordAudit(actor.username, "security", "clear_all_lockouts", "all", `Cleared ${cleared} active brute-force lockouts`);
        res.json({ ok: true, cleared });
      }
    );

    /* ------------------- Unified Bots, Arena & AI Control ------------------- */
    app.get("/api/admin/bots/summary", requireAdmin, async (_req: Request, res: Response) => {
      try {
        const bots = await this.buildBotsSummary();
        res.json({ ok: true, bots });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to load bots summary.",
        });
      }
    });

    app.post(
      "/api/admin/bots/action",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        const actor = getActor(req);
        const body = (req.body ?? {}) as {
          target?: unknown;
          action?: unknown;
          profileId?: unknown;
          symbol?: unknown;
          timeframe?: unknown;
          epochs?: unknown;
          years?: unknown;
        };
        const target = String(body.target || "");
        const action = String(body.action || "");

        try {
          if (target === "arena") {
            const profileId: ArenaProfileId = normalizeArenaProfileId(
              typeof body.profileId === "string" ? body.profileId : "gold"
            );
            if (action === "tick") {
              const r = await this.deps.arenaService.runTick({ source: "manual", force: true, profileId });
              this.recordAudit(actor.username, "bots", "arena_tick", profileId, `Triggered manual Arena tick on ${profileId}`);
              res.json({ ok: true, result: r, bots: await this.buildBotsSummary() });
              return;
            }
            if (action === "tick_all") {
              const r = await this.deps.arenaService.runAllProfilesTick({ source: "manual", force: true, activeProfileId: profileId });
              this.recordAudit(actor.username, "bots", "arena_tick_all", "all_profiles", "Triggered parallel Arena tick across Gold, Crypto & Forex");
              res.json({ ok: true, result: r, bots: await this.buildBotsSummary() });
              return;
            }
            if (action === "warm_start") {
              const r = await this.deps.arenaService.runWarmStart(profileId);
              this.recordAudit(actor.username, "bots", "arena_warm_start", profileId, `Triggered historical warm-start on Arena ${profileId}`);
              res.json({ ok: true, result: r, bots: await this.buildBotsSummary() });
              return;
            }
            if (action === "evolve") {
              await this.deps.arenaService.evolveNow(profileId);
              this.recordAudit(actor.username, "bots", "arena_evolve", profileId, `Triggered evolution generation on Arena ${profileId}`);
              res.json({ ok: true, bots: await this.buildBotsSummary() });
              return;
            }
            if (action === "pause" || action === "resume") {
              await this.deps.arenaService.updateConfig({ enabled: action === "resume" }, profileId);
              this.recordAudit(actor.username, "bots", `arena_${action}`, profileId, `${action === "pause" ? "Paused" : "Resumed"} Arena profile ${profileId}`);
              res.json({ ok: true, bots: await this.buildBotsSummary() });
              return;
            }
            if (action === "reset") {
              await this.deps.arenaService.resetArena(true, profileId);
              this.recordAudit(actor.username, "bots", "arena_reset", profileId, `Reset Arena profile ${profileId} to Generation 1`);
              res.json({ ok: true, bots: await this.buildBotsSummary() });
              return;
            }
          }

          if (target === "aat") {
            const primaryId = this.deps.aatService.getConfiguredSchedulerAccountIds()[0] || "master-env";
            if (action === "pause") {
              await this.deps.aatService.pause(primaryId, { flushImmediately: true });
              this.recordAudit(actor.username, "bots", "aat_pause", primaryId, "Paused Autonomous AI Trader (AAT)");
              res.json({ ok: true, bots: await this.buildBotsSummary() });
              return;
            }
            if (action === "resume") {
              await this.deps.aatService.start(primaryId, { flushImmediately: true });
              this.recordAudit(actor.username, "bots", "aat_resume", primaryId, "Resumed Autonomous AI Trader (AAT)");
              res.json({ ok: true, bots: await this.buildBotsSummary() });
              return;
            }
            if (action === "kill_switch_engage" || action === "kill_switch_clear") {
              const engage = action === "kill_switch_engage";
              this.deps.aatService.setGlobalKillSwitch(engage, "Admin Control Center action");
              await this.deps.aatService.triggerKillSwitch(
                primaryId,
                engage ? "ENGAGE" : "CLEAR",
                "Admin Control Center action",
                { flushImmediately: true }
              );
              this.recordAudit(actor.username, "bots", action, primaryId, `${engage ? "Engaged" : "Cleared"} AAT global kill-switch`);
              res.json({ ok: true, bots: await this.buildBotsSummary() });
              return;
            }
            if (action === "cycle") {
              await this.deps.aatService.runDueBackgroundCycles();
              this.recordAudit(actor.username, "bots", "aat_cycle", primaryId, "Triggered AAT background evaluation cycle");
              res.json({ ok: true, bots: await this.buildBotsSummary() });
              return;
            }
          }

          if (target === "fvg") {
            const primaryId = this.deps.fvgService.getConfiguredSchedulerAccountIds()[0] || "master-env";
            if (action === "enable" || action === "pause") {
              await this.deps.fvgService.updateConfig(primaryId, {
                config: { enabled: action === "enable" },
                flushNow: true,
              });
              this.recordAudit(actor.username, "bots", `fvg_${action}`, primaryId, `${action === "enable" ? "Enabled" : "Paused"} 24/7 FVG Bot`);
              res.json({ ok: true, bots: await this.buildBotsSummary() });
              return;
            }
            if (action === "scan") {
              await this.deps.fvgService.runTick(primaryId, "manual");
              this.recordAudit(actor.username, "bots", "fvg_scan", primaryId, "Triggered manual 24/7 FVG Bot scan");
              res.json({ ok: true, bots: await this.buildBotsSummary() });
              return;
            }
          }

          if (target === "brain") {
            const sym = String(body.symbol || "XAUUSD").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
            const tfRaw = String(body.timeframe || "4h").toLowerCase();
            const tf: Timeframe = tfRaw === "1h" || tfRaw === "1d" ? (tfRaw as Timeframe) : "4h";
            if (action === "train_one") {
              const r = await this.deps.marketBrainService.trainOne({
                symbol: sym,
                timeframe: tf,
                epochs: Number.isFinite(Number(body.epochs)) ? Number(body.epochs) : 4,
                years: Number.isFinite(Number(body.years)) ? Number(body.years) : 3,
              });
              this.recordAudit(actor.username, "ai", "train_market_brain", `${sym}__${tf}`, `Trained isolated neural brain ${sym}__${tf} (ok=${r.ok})`);
              res.json({ ok: r.ok, result: r, bots: await this.buildBotsSummary() });
              return;
            }
          }

          res.status(400).json({ ok: false, error: `Unsupported bot action: ${target}/${action}` });
        } catch (err) {
          res.status(500).json({
            ok: false,
            error: err instanceof Error ? err.message : "Bot control action failed.",
          });
        }
      }
    );

    /* --------------------- Storage, Flush & System Controls ------------------ */
    app.post(
      "/api/admin/system/flush",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        const actor = getActor(req);
        await this.flushAdminDocs();
        const summary = await this.deps.checkpointCoordinator.flushAll({
          force: true,
          reason: `admin-manual:${actor.username}`,
        });
        this.recordAudit(actor.username, "storage", "force_flush_all", "storage", "Forced full database checkpoint flush across ML, Arena, AAT & FVG");
        res.json({ ok: true, summary });
      }
    );

    app.post(
      "/api/admin/system/wake-all",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        const actor = getActor(req);
        this.deps.arenaService.wakeFromHealthPing(true);
        this.deps.aatService.wakeFromHealthPing(true);
        this.deps.fvgService.wakeFromHealthPing(true);
        this.recordAudit(actor.username, "bots", "wake_all_engines", "background_loops", "Woke Arena, AAT & FVG 24/7 background loops");
        res.json({ ok: true });
      }
    );

    /* ----------------------------- Audit Logs ------------------------------- */
    app.get("/api/admin/audit-logs", requireAdmin, async (_req: Request, res: Response) => {
      await this.ensureHydrated();
      res.json({ ok: true, logs: this.auditLogs });
    });

    app.delete(
      "/api/admin/audit-logs",
      requireCsrfOrigin,
      requireAdmin,
      async (req: Request, res: Response) => {
        await this.ensureHydrated();
        const actor = getActor(req);
        this.auditLogs = [];
        this.recordAudit(actor.username, "security", "clear_audit_logs", "all", "Audit log history cleared by administrator");
        await this.persistDocNow(DOC_AUDIT_LOGS);
        res.json({ ok: true, logs: this.auditLogs });
      }
    );
  }
}

export function registerAdminControlRoutes(
  app: Express,
  deps: {
    store: AuthAndSyncStore;
    authGate: AuthMiddlewareBundle;
    arenaService: ArenaService;
    aatService: AatService;
    fvgService: FvgBotService;
    marketBrainService: MarketBrainService;
    checkpointCoordinator: ServerCheckpointCoordinator;
  }
): AdminControlService {
  const service = new AdminControlService(deps);
  void service.ensureHydrated();
  service.registerRoutes(app);
  return service;
}
