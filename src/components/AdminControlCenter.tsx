import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bell,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  Database,
  Download,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  Mail,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldCheck,
  Sliders,
  Trash2,
  Unlock,
  UserCheck,
  UserPlus,
  Users,
  X,
  Zap,
} from "lucide-react";
import type {
  ActiveLockoutInfo,
  ActiveSessionInfo,
  AdminAuditLogItem,
  AdminBotsSummary,
  AdminOverviewPayload,
  AuditLogCategory,
  EmailLogItem,
  SiteAdminConfig,
  SiteAnnouncement,
} from "../lib/adminTypes";
import {
  clearAdminAuditLogs,
  clearAdminLockout,
  clearAllAdminLockouts,
  fetchAdminAuditLogs,
  fetchAdminBotsSummary,
  fetchAdminLockouts,
  fetchAdminNotifications,
  fetchAdminOverview,
  fetchAdminSessions,
  fetchEmailLogs,
  fetchSiteAdminConfig,
  forceAdminStorageFlush,
  resetSiteAdminConfig,
  revokeAdminSession,
  revokeAllOtherSessions,
  saveSiteAdminConfig,
  wakeAllAdminEngines,
} from "../lib/adminApi";
import {
  approvePendingLogin,
  createAdminUser,
  deleteAdminUser,
  listAdminUsers,
  listPendingLoginRequests,
  rejectPendingLogin,
  updateAdminUser,
  type AuthRole,
  type ManagedUser,
  type PendingLoginItem,
  type SmtpStatus,
} from "../lib/authApi";
import {
  AdminEmailSection,
  AdminNotificationsSection,
} from "./admin/AdminEmailNotificationsSections";
import {
  AdminAiSection,
  AdminBotsSection,
  AdminSiteSettingsSection,
} from "./admin/AdminSiteAndBotsSections";

export type AdminSectionId =
  | "overview"
  | "users"
  | "emails"
  | "notifications"
  | "site"
  | "bots"
  | "ai"
  | "storage"
  | "security";

interface AdminControlCenterProps {
  lang: "en" | "fa";
  currentUserId?: string | null;
  initialSection?: AdminSectionId;
  highlightRequestId?: string | null;
  onRuntimeConfigUpdated: () => void;
  onPendingApprovalsCountChange?: (count: number) => void;
  onExitAdmin?: () => void;
}

function formatUptime(sec: number, isFa: boolean): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (isFa) {
    if (d > 0) return `${d} روز و ${h} ساعت`;
    if (h > 0) return `${h} ساعت و ${m} دقیقه`;
    return `${m} دقیقه`;
  }
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function formatDateShort(isoOrMs: string | number | null | undefined, isFa: boolean): string {
  if (!isoOrMs) return "—";
  const d = typeof isoOrMs === "number" ? new Date(isoOrMs) : new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    return d.toLocaleString(isFa ? "fa-IR" : "en-US", {
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return d.toISOString().slice(0, 16).replace("T", " ");
  }
}

export const AdminControlCenter: React.FC<AdminControlCenterProps> = ({
  lang,
  currentUserId,
  initialSection = "overview",
  highlightRequestId = null,
  onRuntimeConfigUpdated,
  onPendingApprovalsCountChange,
  onExitAdmin,
}) => {
  const isFa = lang === "fa";
  const [section, setSection] = useState<AdminSectionId>(initialSection);

  // Core loaded state
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [banner, setBanner] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [overview, setOverview] = useState<AdminOverviewPayload | null>(null);
  const [config, setConfig] = useState<SiteAdminConfig | null>(null);
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [pendingLogins, setPendingLogins] = useState<PendingLoginItem[]>([]);
  const [smtpStatus, setSmtpStatus] = useState<SmtpStatus | null>(null);
  const [emailLogs, setEmailLogs] = useState<EmailLogItem[]>([]);
  const [announcements, setAnnouncements] = useState<SiteAnnouncement[]>([]);
  const [sessions, setSessions] = useState<ActiveSessionInfo[]>([]);
  const [lockouts, setLockouts] = useState<ActiveLockoutInfo[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [bots, setBots] = useState<AdminBotsSummary | null>(null);

  // Quick global actions busy state
  const [busyGlobal, setBusyGlobal] = useState<string | null>(null);
  const [confirmResetConfig, setConfirmResetConfig] = useState(false);

  // Users section local state
  const [userSearch, setUserSearch] = useState("");
  const [userRoleFilter, setUserRoleFilter] = useState<"all" | AuthRole>("all");
  const [userStatusFilter, setUserStatusFilter] = useState<"all" | "active" | "paused">("all");
  const [showCreateUser, setShowCreateUser] = useState(false);
  const [newUsername, setNewUsername] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newRole, setNewRole] = useState<AuthRole>("member");
  const [creatingUser, setCreatingUser] = useState(false);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [resetPwdUserId, setResetPwdUserId] = useState<string | null>(null);
  const [resetPwdValue, setResetPwdValue] = useState("");
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);

  // Security & Audit section filters
  const [auditSearch, setAuditSearch] = useState("");
  const [auditCategory, setAuditCategory] = useState<"all" | AuditLogCategory>("all");
  const [confirmClearAudit, setConfirmClearAudit] = useState(false);
  const [busySecurityKey, setBusySecurityKey] = useState<string | null>(null);

  const showBanner = useCallback((type: "ok" | "err", text: string) => {
    setBanner({ type, text });
  }, []);

  useEffect(() => {
    if (initialSection) {
      setSection(initialSection);
    }
  }, [initialSection]);

  useEffect(() => {
    if (highlightRequestId) {
      setSection("users");
    }
  }, [highlightRequestId]);

  const loadAll = useCallback(async (isInitial = false) => {
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    try {
      const [
        ovRes,
        cfgRes,
        usrRes,
        pendRes,
        emRes,
        notRes,
        sesRes,
        lckRes,
        audRes,
      ] = await Promise.all([
        fetchAdminOverview(),
        fetchSiteAdminConfig(),
        listAdminUsers(),
        listPendingLoginRequests(),
        fetchEmailLogs(),
        fetchAdminNotifications(),
        fetchAdminSessions(),
        fetchAdminLockouts(),
        fetchAdminAuditLogs(),
      ]);

      setOverview(ovRes);
      setBots(ovRes.bots);
      setConfig(cfgRes);
      setUsers(usrRes.users);
      setSmtpStatus(emRes.smtpStatus || usrRes.smtpStatus);
      setPendingLogins(pendRes);
      setEmailLogs(emRes.logs);
      setAnnouncements(notRes.announcements);
      setSessions(sesRes);
      setLockouts(lckRes);
      setAuditLogs(audRes);
    } catch (err) {
      showBanner(
        "err",
        err instanceof Error
          ? err.message
          : isFa
          ? "بارگذاری اطلاعات پنل ادمین با خطا مواجه شد."
          : "Failed to load Admin Control Center data."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isFa, showBanner]);

  useEffect(() => {
    void loadAll(true);
  }, [loadAll]);

  const refreshEmails = useCallback(async () => {
    try {
      const [emRes, audRes] = await Promise.all([fetchEmailLogs(), fetchAdminAuditLogs()]);
      setEmailLogs(emRes.logs);
      setSmtpStatus(emRes.smtpStatus);
      setAuditLogs(audRes);
    } catch {
      // ignore
    }
  }, []);

  const refreshNotifications = useCallback(async () => {
    try {
      const [notRes, ovRes, audRes] = await Promise.all([
        fetchAdminNotifications(),
        fetchAdminOverview(),
        fetchAdminAuditLogs(),
      ]);
      setAnnouncements(notRes.announcements);
      setOverview(ovRes);
      setAuditLogs(audRes);
    } catch {
      // ignore
    }
  }, []);

  const refreshBots = useCallback(async () => {
    try {
      const [bRes, ovRes, audRes] = await Promise.all([
        fetchAdminBotsSummary(),
        fetchAdminOverview(),
        fetchAdminAuditLogs(),
      ]);
      setBots(bRes);
      setOverview(ovRes);
      setAuditLogs(audRes);
    } catch {
      // ignore
    }
  }, []);

  const refreshUsersAndPending = useCallback(async () => {
    try {
      const [usrRes, pendRes, ovRes, audRes] = await Promise.all([
        listAdminUsers(),
        listPendingLoginRequests(),
        fetchAdminOverview(),
        fetchAdminAuditLogs(),
      ]);
      setUsers(usrRes.users);
      setPendingLogins(pendRes);
      setOverview(ovRes);
      setAuditLogs(audRes);
    } catch {
      // ignore
    }
  }, []);

  const refreshSecurity = useCallback(async () => {
    try {
      const [sesRes, lckRes, audRes, ovRes] = await Promise.all([
        fetchAdminSessions(),
        fetchAdminLockouts(),
        fetchAdminAuditLogs(),
        fetchAdminOverview(),
      ]);
      setSessions(sesRes);
      setLockouts(lckRes);
      setAuditLogs(audRes);
      setOverview(ovRes);
    } catch {
      // ignore
    }
  }, []);

  const handleSaveConfig = useCallback(
    async (override?: SiteAdminConfig) => {
      const target = override ?? config;
      if (!target) return;
      setSavingConfig(true);
      try {
        const saved = await saveSiteAdminConfig(target);
        setConfig(saved);
        onRuntimeConfigUpdated();
        const [ovRes, audRes] = await Promise.all([fetchAdminOverview(), fetchAdminAuditLogs()]);
        setOverview(ovRes);
        setAuditLogs(audRes);
        showBanner(
          "ok",
          isFa
            ? "تنظیمات کل سایت با موفقیت ذخیره و به‌صورت زنده اعمال شد."
            : "Site-wide settings saved and applied live."
        );
      } catch (err) {
        showBanner(
          "err",
          err instanceof Error
            ? err.message
            : isFa
            ? "ذخیره تنظیمات با خطا مواجه شد."
            : "Could not save settings."
        );
      } finally {
        setSavingConfig(false);
      }
    },
    [config, isFa, onRuntimeConfigUpdated, showBanner]
  );

  const handleResetConfig = useCallback(async () => {
    setSavingConfig(true);
    try {
      const restored = await resetSiteAdminConfig();
      setConfig(restored);
      setConfirmResetConfig(false);
      onRuntimeConfigUpdated();
      const [ovRes, audRes] = await Promise.all([fetchAdminOverview(), fetchAdminAuditLogs()]);
      setOverview(ovRes);
      setAuditLogs(audRes);
      showBanner(
        "ok",
        isFa ? "تمام تنظیمات سایت به حالت پیش‌فرض کارخانه بازگردانی شد." : "Site configuration reset to factory defaults."
      );
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Reset failed");
    } finally {
      setSavingConfig(false);
    }
  }, [isFa, onRuntimeConfigUpdated, showBanner]);

  const handleToggleMaintenanceQuick = async () => {
    if (!config) return;
    const next: SiteAdminConfig = {
      ...config,
      maintenance: {
        ...config.maintenance,
        enabled: !config.maintenance.enabled,
      },
    };
    setConfig(next);
    await handleSaveConfig(next);
  };

  const handleForceFlush = async () => {
    setBusyGlobal("flush");
    try {
      await forceAdminStorageFlush();
      await loadAll(false);
      showBanner(
        "ok",
        isFa
          ? "تمام حافظه‌های موقت (ML، آرنا، AAT، FVG و ادمین) با موفقیت در دیتابیس ذخیره شد."
          : "All dirty states (ML, Arena, AAT, FVG, Admin) flushed to storage."
      );
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Flush failed");
    } finally {
      setBusyGlobal(null);
    }
  };

  const handleWakeAllEngines = async () => {
    setBusyGlobal("wake");
    try {
      await wakeAllAdminEngines();
      await loadAll(false);
      showBanner(
        "ok",
        isFa
          ? "تمام موتورهای معاملاتی (آرنا ۳ بازار، AAT و FVG) بیدار و یک چرخه اجرا شدند."
          : "All trading engines (3-market Arena, AAT, FVG) woken and cycled."
      );
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Wake failed");
    } finally {
      setBusyGlobal(null);
    }
  };

  const handleExportConfigJson = () => {
    if (!config) return;
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `site-admin-config-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showBanner("ok", isFa ? "فایل پشتیبان تنظیمات دانلود شد." : "Configuration JSON backup downloaded.");
  };

  /* --------------------------- Users & Approvals handlers --------------------------- */

  const handleApproveLogin = async (requestId: string) => {
    setBusyApprovalId(requestId);
    try {
      const res = await approvePendingLogin(requestId);
      setPendingLogins((prev) =>
        prev.map((item) =>
          item.requestId === requestId ? { ...item, approved: true, approvedAtMs: Date.now() } : item
        )
      );
      await refreshUsersAndPending();
      await refreshEmails();
      showBanner(
        res.otpDispatched ? "ok" : "err",
        res.otpDispatched
          ? isFa
            ? "درخواست ورود تایید شد و کد ۶ رقمی OTP برای کاربر ایمیل گردید."
            : "Login approved and 6-digit OTP emailed to the user."
          : res.emailError ||
              (isFa ? "تایید ثبت شد اما ارسال ایمیل OTP با خطا مواجه شد." : "Approved, but OTP email failed.")
      );
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Approval failed");
    } finally {
      setBusyApprovalId(null);
    }
  };

  const handleRejectLogin = async (requestId: string) => {
    setBusyApprovalId(requestId);
    try {
      await rejectPendingLogin(requestId);
      setPendingLogins((prev) =>
        prev.map((item) => (item.requestId === requestId ? { ...item, rejected: true } : item))
      );
      await refreshUsersAndPending();
      showBanner("ok", isFa ? "درخواست ورود رد شد." : "Login request rejected.");
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Rejection failed");
    } finally {
      setBusyApprovalId(null);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUsername.trim() || !newEmail.trim() || !newPassword) return;
    setCreatingUser(true);
    try {
      await createAdminUser({
        username: newUsername.trim(),
        email: newEmail.trim(),
        displayName: newDisplayName.trim() || newUsername.trim(),
        password: newPassword,
        role: newRole,
      });
      setNewUsername("");
      setNewEmail("");
      setNewDisplayName("");
      setNewPassword("");
      setNewRole("member");
      setShowCreateUser(false);
      await refreshUsersAndPending();
      showBanner("ok", isFa ? "حساب کاربری جدید با موفقیت ایجاد شد." : "New user account created.");
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Failed to create user");
    } finally {
      setCreatingUser(false);
    }
  };

  const handleToggleUserActive = async (u: ManagedUser) => {
    setBusyUserId(u.userId);
    try {
      await updateAdminUser(u.userId, { active: !u.active });
      await refreshUsersAndPending();
      showBanner(
        "ok",
        u.active
          ? isFa
            ? `دسترسی کاربر ${u.username} موقتاً مسدود شد.`
            : `User ${u.username} suspended.`
          : isFa
          ? `کاربر ${u.username} مجدداً فعال شد.`
          : `User ${u.username} re-activated.`
      );
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Update failed");
    } finally {
      setBusyUserId(null);
    }
  };

  const handleChangeUserRole = async (u: ManagedUser, nextRole: AuthRole) => {
    if (u.role === nextRole) return;
    setBusyUserId(u.userId);
    try {
      await updateAdminUser(u.userId, { role: nextRole });
      await refreshUsersAndPending();
      showBanner(
        "ok",
        isFa
          ? `نقش کاربر ${u.username} به ${nextRole === "admin" ? "ادمین" : "عضو"} تغییر یافت.`
          : `Role for ${u.username} updated to ${nextRole}.`
      );
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Role update failed");
    } finally {
      setBusyUserId(null);
    }
  };

  const handleResetUserPassword = async (u: ManagedUser) => {
    if (resetPwdValue.trim().length < 6) {
      showBanner("err", isFa ? "رمز عبور جدید باید حداقل ۶ کاراکتر باشد." : "New password must be at least 6 characters.");
      return;
    }
    setBusyUserId(u.userId);
    try {
      await updateAdminUser(u.userId, { newPassword: resetPwdValue });
      setResetPwdUserId(null);
      setResetPwdValue("");
      await refreshUsersAndPending();
      showBanner(
        "ok",
        isFa
          ? `رمز عبور کاربر ${u.username} بازنشانی شد و نشست‌های قبلی او بسته شد.`
          : `Password reset for ${u.username} and existing sessions revoked.`
      );
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Password reset failed");
    } finally {
      setBusyUserId(null);
    }
  };

  const handleDeleteUser = async (u: ManagedUser) => {
    setBusyUserId(u.userId);
    try {
      await deleteAdminUser(u.userId);
      setConfirmDeleteUserId(null);
      await refreshUsersAndPending();
      showBanner("ok", isFa ? `کاربر ${u.username} به‌طور کامل حذف شد.` : `User ${u.username} deleted.`);
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusyUserId(null);
    }
  };

  /* --------------------------- Security & Audit handlers --------------------------- */

  const handleRevokeSession = async (sid: string) => {
    setBusySecurityKey(`ses:${sid}`);
    try {
      await revokeAdminSession(sid);
      await refreshSecurity();
      showBanner("ok", isFa ? "نشست انتخاب‌شده باطل شد." : "Session revoked.");
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Revoke failed");
    } finally {
      setBusySecurityKey(null);
    }
  };

  const handleRevokeOtherSessions = async () => {
    setBusySecurityKey("ses:others");
    try {
      const res = await revokeAllOtherSessions();
      await refreshSecurity();
      showBanner(
        "ok",
        isFa ? `${res.revoked} نشست فعال دیگر باطل شد.` : `Revoked ${res.revoked} other active session(s).`
      );
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Revoke failed");
    } finally {
      setBusySecurityKey(null);
    }
  };

  const handleClearLockout = async (keyHash: string) => {
    setBusySecurityKey(`lck:${keyHash}`);
    try {
      await clearAdminLockout(keyHash);
      await refreshSecurity();
      showBanner("ok", isFa ? "قفل امنیتی انتخاب‌شده رفع شد." : "Lockout cleared.");
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Failed to clear lockout");
    } finally {
      setBusySecurityKey(null);
    }
  };

  const handleClearAllLockouts = async () => {
    setBusySecurityKey("lck:all");
    try {
      const res = await clearAllAdminLockouts();
      await refreshSecurity();
      showBanner("ok", isFa ? `${res.cleared} قفل امنیتی پاک شد.` : `Cleared ${res.cleared} lockout(s).`);
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Failed to clear lockouts");
    } finally {
      setBusySecurityKey(null);
    }
  };

  const handleClearAuditLogs = async () => {
    setBusySecurityKey("audit:clear");
    try {
      const next = await clearAdminAuditLogs();
      setAuditLogs(next);
      setConfirmClearAudit(false);
      showBanner("ok", isFa ? "تاریخچه گزارش عملیات ادمین پاکسازی شد." : "Audit log history cleared.");
    } catch (err) {
      showBanner("err", err instanceof Error ? err.message : "Failed to clear audit logs");
    } finally {
      setBusySecurityKey(null);
    }
  };

  /* --------------------------- Derived Lists --------------------------- */

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (userRoleFilter !== "all" && u.role !== userRoleFilter) return false;
      if (userStatusFilter === "active" && !u.active) return false;
      if (userStatusFilter === "paused" && u.active) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q)
      );
    });
  }, [users, userSearch, userRoleFilter, userStatusFilter]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditLogs.filter((item) => {
      if (auditCategory !== "all" && item.category !== auditCategory) return false;
      if (!q) return true;
      return (
        item.actor.toLowerCase().includes(q) ||
        item.action.toLowerCase().includes(q) ||
        item.target.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditSearch, auditCategory]);

  const pendingActiveCount = useMemo(
    () => pendingLogins.filter((p) => !p.approved && !p.rejected).length,
    [pendingLogins]
  );

  useEffect(() => {
    if (!loading) {
      onPendingApprovalsCountChange?.(pendingActiveCount);
    }
  }, [loading, pendingActiveCount, onPendingApprovalsCountChange]);

  const navItems: Array<{
    id: AdminSectionId;
    labelFa: string;
    labelEn: string;
    icon: React.ReactNode;
    counter?: number;
  }> = [
    {
      id: "overview",
      labelFa: "نمای کلی و سلامت",
      labelEn: "Overview & Health",
      icon: <LayoutDashboard className="w-4 h-4 shrink-0" />,
    },
    {
      id: "users",
      labelFa: "کاربران و تایید ورود",
      labelEn: "Users & Approvals",
      icon: <Users className="w-4 h-4 shrink-0" />,
      counter: pendingActiveCount > 0 ? pendingActiveCount : undefined,
    },
    {
      id: "emails",
      labelFa: "مدیریت ایمیل‌ها",
      labelEn: "Email Center",
      icon: <Mail className="w-4 h-4 shrink-0" />,
    },
    {
      id: "notifications",
      labelFa: "نوتیفیکیشن و اعلان‌ها",
      labelEn: "Notifications",
      icon: <Bell className="w-4 h-4 shrink-0" />,
      counter: overview?.counts.activeAnnouncements || undefined,
    },
    {
      id: "site",
      labelFa: "تنظیمات و دسترسی سایت",
      labelEn: "Site & Modules",
      icon: <Sliders className="w-4 h-4 shrink-0" />,
    },
    {
      id: "bots",
      labelFa: "ربات‌ها و آرنا (۳ بازار)",
      labelEn: "Bots & Arena",
      icon: <Bot className="w-4 h-4 shrink-0" />,
    },
    {
      id: "ai",
      labelFa: "هوش مصنوعی و شبکه‌ها",
      labelEn: "AI & Neural Brains",
      icon: <Brain className="w-4 h-4 shrink-0" />,
    },
    {
      id: "storage",
      labelFa: "دیتابیس، حافظه و بکاپ",
      labelEn: "Storage & Sync",
      icon: <Database className="w-4 h-4 shrink-0" />,
    },
    {
      id: "security",
      labelFa: "امنیت، نشست‌ها و لاگ",
      labelEn: "Security & Audit",
      icon: <Shield className="w-4 h-4 shrink-0" />,
      counter: lockouts.length > 0 ? lockouts.length : undefined,
    },
  ];

  if (loading && !overview) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[420px] bg-rm-surface border border-rm-border rounded-xl p-8 text-center">
        <Loader2 className="w-6 h-6 animate-spin text-rm-accent mb-3" />
        <p className="text-sm font-semibold text-rm-ink">
          {isFa ? "در حال بارگذاری مرکز مدیریت کل سایت..." : "Loading Full-Site Admin Control Center..."}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-8">
      {/* Top Command Header */}
      <header className="bg-rm-surface border border-rm-border rounded-xl p-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-lg bg-rm-elevated border border-rm-border flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-rm-accent" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-base font-bold text-rm-ink tracking-tight">
                {isFa ? "مرکز مدیریت جامع کل سایت" : "Full-Site Admin Control Center"}
              </h1>
              {overview?.maintenanceEnabled && (
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-rm-amber">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {isFa ? "حالت تعمیرات فعال" : "Maintenance ON"}
                </span>
              )}
            </div>
            <p className="text-xs text-rm-muted mt-0.5 truncate">
              {isFa
                ? "کنترل جزء‌به‌جزء کاربران، ایمیل‌ها، نوتیفیکیشن‌ها، دسترسی بخش‌ها، ربات‌ها، آرنا، شبکه‌های عصبی، دیتابیس و امنیت"
                : "Granular control over users, emails, notifications, module access, bots, 3-market arena, neural brains, storage & security"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void loadAll(false)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs font-medium text-rm-body hover:text-rm-ink hover:border-rm-muted transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            {isFa ? "بروزرسانی همه" : "Refresh All"}
          </button>

          <button
            type="button"
            onClick={handleForceFlush}
            disabled={busyGlobal !== null}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs font-medium text-rm-body hover:text-rm-ink hover:border-rm-muted transition-colors whitespace-nowrap"
          >
            {busyGlobal === "flush" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Database className="w-3.5 h-3.5 text-rm-jade" />
            )}
            {isFa ? "ذخیره فوری دیتابیس" : "Force Flush"}
          </button>

          {onExitAdmin && (
            <button
              type="button"
              onClick={onExitAdmin}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-rm-border text-xs font-medium text-rm-muted hover:text-rm-ink transition-colors whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5" />
              {isFa ? "بازگشت به تریدینگ" : "Back to Terminal"}
            </button>
          )}
        </div>
      </header>

      {/* Status Toast Banner */}
      {banner && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg border text-xs font-medium ${
            banner.type === "ok"
              ? "bg-rm-surface border-rm-jade/40 text-rm-jade"
              : "bg-rm-surface border-rm-crimson/40 text-rm-crimson"
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {banner.type === "ok" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span className="truncate">{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-rm-muted hover:text-rm-ink shrink-0"
            aria-label="Dismiss"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Split Workspace: Left/Start Section Rail + Right Content */}
      <div className="flex flex-col lg:flex-row gap-4 items-start">
        {/* Section Navigation */}
        <nav
          aria-label="Admin sections"
          className="w-full lg:w-60 shrink-0 bg-rm-surface border border-rm-border rounded-xl p-2 flex lg:flex-col gap-1 overflow-x-auto lg:overflow-visible"
        >
          {navItems.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 lg:w-full ${
                  active
                    ? "bg-rm-accent text-rm-accent-contrast"
                    : "text-rm-body hover:bg-rm-elevated hover:text-rm-ink"
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  {item.icon}
                  <span className="truncate">{isFa ? item.labelFa : item.labelEn}</span>
                </span>
                {item.counter !== undefined && item.counter > 0 && (
                  <span
                    className={`font-mono tabular-nums text-[11px] font-bold px-1.5 py-0.5 rounded ${
                      active ? "bg-black/20 text-rm-accent-contrast" : "bg-rm-elevated text-rm-ink"
                    }`}
                  >
                    {item.counter}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Active Section Body */}
        <div className="flex-1 min-w-0 w-full space-y-4">
          {/* ======================== 1. OVERVIEW ======================== */}
          {section === "overview" && overview && config && (
            <div className="space-y-4">
              {/* KPI Metrics Strip */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div className="bg-rm-surface border border-rm-border rounded-xl p-3.5">
                  <div className="text-[11px] font-semibold text-rm-muted">
                    {isFa ? "کاربران فعال / کل" : "Active / Total Users"}
                  </div>
                  <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-rm-ink">
                    {overview.counts.activeUsers}
                    <span className="text-xs font-normal text-rm-muted"> / {overview.counts.totalUsers}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-rm-subtle font-mono tabular-nums">
                    {isFa
                      ? `${overview.counts.adminUsers} ادمین · ${overview.counts.pendingLogins} در انتظار تایید`
                      : `${overview.counts.adminUsers} admins · ${overview.counts.pendingLogins} pending`}
                  </div>
                </div>

                <div className="bg-rm-surface border border-rm-border rounded-xl p-3.5">
                  <div className="text-[11px] font-semibold text-rm-muted">
                    {isFa ? "نشست‌های فعال و قفل‌ها" : "Sessions & Lockouts"}
                  </div>
                  <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-rm-ink">
                    {overview.counts.activeSessions}
                  </div>
                  <div className="mt-1 text-[11px] text-rm-subtle font-mono tabular-nums">
                    {isFa
                      ? `${overview.counts.activeLockouts} قفل امنیتی · ${overview.counts.auditEvents} لاگ`
                      : `${overview.counts.activeLockouts} lockouts · ${overview.counts.auditEvents} audit events`}
                  </div>
                </div>

                <div className="bg-rm-surface border border-rm-border rounded-xl p-3.5">
                  <div className="text-[11px] font-semibold text-rm-muted">
                    {isFa ? "ایمیل ۲۴ ساعت اخیر" : "Emails (24h)"}
                  </div>
                  <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-rm-jade">
                    {overview.counts.emailsSent24h}
                    {overview.counts.emailsFailed24h > 0 && (
                      <span className="text-xs text-rm-crimson font-semibold ms-1.5">
                        ({overview.counts.emailsFailed24h} {isFa ? "خطا" : "failed"})
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-rm-subtle">
                    {overview.integrations.smtpConfigured
                      ? isFa
                        ? "سرویس ایمیل آماده"
                        : "Mail transport ready"
                      : isFa
                      ? "سرویس ایمیل تنظیم نشده"
                      : "Mail not configured"}
                  </div>
                </div>

                <div className="bg-rm-surface border border-rm-border rounded-xl p-3.5">
                  <div className="text-[11px] font-semibold text-rm-muted">
                    {isFa ? "آپتایم سرور و حافظه" : "Server Uptime & RAM"}
                  </div>
                  <div className="mt-1.5 text-lg font-bold font-mono tabular-nums text-rm-ink">
                    {formatUptime(overview.server.uptimeSec, isFa)}
                  </div>
                  <div className="mt-1 text-[11px] text-rm-subtle font-mono tabular-nums">
                    RSS {overview.server.memoryRssMb}MB · Heap {overview.server.memoryHeapUsedMb}MB
                  </div>
                </div>
              </div>

              {/* Quick Global Controls */}
              <div className="bg-rm-surface border border-rm-border rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-rm-ink">
                    {isFa ? "عملیات سریع کل سایت" : "Global Quick Controls"}
                  </h2>
                  <span className="text-[11px] font-mono tabular-nums text-rm-subtle">
                    {overview.server.nodeVersion} · {overview.storage.backend}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
                  <button
                    type="button"
                    onClick={handleToggleMaintenanceQuick}
                    disabled={savingConfig}
                    className={`flex items-center justify-center gap-2 h-10 px-3 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${
                      config.maintenance.enabled
                        ? "bg-rm-amber/15 border-rm-amber/40 text-rm-amber"
                        : "bg-rm-elevated border-rm-border text-rm-ink hover:border-rm-muted"
                    }`}
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    {config.maintenance.enabled
                      ? isFa
                        ? "خاموش کردن حالت تعمیرات"
                        : "Disable Maintenance"
                      : isFa
                      ? "فعال‌سازی حالت تعمیرات"
                      : "Enable Maintenance"}
                  </button>

                  <button
                    type="button"
                    onClick={handleWakeAllEngines}
                    disabled={busyGlobal !== null}
                    className="flex items-center justify-center gap-2 h-10 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs font-semibold text-rm-ink hover:border-rm-muted transition-colors whitespace-nowrap"
                  >
                    {busyGlobal === "wake" ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Zap className="w-4 h-4 text-rm-amber shrink-0" />
                    )}
                    {isFa ? "بیدار کردن کل موتورها" : "Wake All Engines"}
                  </button>

                  <button
                    type="button"
                    onClick={handleForceFlush}
                    disabled={busyGlobal !== null}
                    className="flex items-center justify-center gap-2 h-10 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs font-semibold text-rm-ink hover:border-rm-muted transition-colors whitespace-nowrap"
                  >
                    {busyGlobal === "flush" ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Database className="w-4 h-4 text-rm-jade shrink-0" />
                    )}
                    {isFa ? "ذخیره فوری تمام دیتابیس‌ها" : "Force Flush Storage"}
                  </button>

                  <button
                    type="button"
                    onClick={() => setSection("notifications")}
                    className="flex items-center justify-center gap-2 h-10 px-3 rounded-lg bg-rm-accent text-rm-accent-contrast text-xs font-semibold hover:opacity-95 transition-opacity whitespace-nowrap"
                  >
                    <Bell className="w-4 h-4 shrink-0" />
                    {isFa ? "انتشار اعلان سراسری" : "Publish Announcement"}
                  </button>
                </div>
              </div>

              {/* Integrations & Engine Snapshot (2 columns) */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Integrations Readiness */}
                <div className="bg-rm-surface border border-rm-border rounded-xl p-4 space-y-2.5">
                  <h2 className="text-sm font-bold text-rm-ink">
                    {isFa ? "وضعیت سرویس‌ها و یکپارچه‌سازی‌ها" : "Integrations & Transport Status"}
                  </h2>
                  <div className="divide-y divide-rm-border text-xs">
                    {[
                      {
                        label: isFa ? "سرویس ارسال ایمیل (SMTP / Webhook)" : "Email Transport (SMTP / Webhook)",
                        ok: overview.integrations.smtpConfigured,
                        meta: overview.integrations.smtpHost || (isFa ? "پیکربندی نشده" : "Not configured"),
                        action: () => setSection("emails"),
                      },
                      {
                        label: isFa ? "ایمیل مقصد ادمین" : "Admin Notification Email",
                        ok: overview.integrations.adminEmailConfigured,
                        meta: config.email.notifyEmailOverride || (overview.integrations.adminEmailConfigured ? "ENV" : "—"),
                        action: () => setSection("emails"),
                      },
                      {
                        label: isFa ? "ربات تلگرام" : "Telegram Bot Channel",
                        ok: overview.integrations.telegramConfigured,
                        meta: overview.integrations.telegramConfigured ? (isFa ? "متصل" : "Connected") : (isFa ? "تنظیم نشده" : "Not set"),
                        action: () => setSection("notifications"),
                      },
                      {
                        label: isFa ? "سرویس تحلیل هوشمند Gemini" : "Gemini AI Briefing",
                        ok: overview.integrations.geminiConfigured,
                        meta: config.modules.gemini_briefing,
                        action: () => setSection("ai"),
                      },
                      {
                        label: isFa ? "موتور دیتابیس پایدار" : "Persistent Database Backend",
                        ok: overview.storage.backend !== "local-fallback",
                        meta: overview.storage.backend,
                        action: () => setSection("storage"),
                      },
                    ].map((row) => (
                      <div key={row.label} className="py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-rm-ink truncate">{row.label}</div>
                          <div className="text-[11px] font-mono text-rm-subtle truncate">{row.meta}</div>
                        </div>
                        <button
                          type="button"
                          onClick={row.action}
                          className={`text-[11px] font-semibold whitespace-nowrap ${
                            row.ok ? "text-rm-jade" : "text-rm-amber"
                          } hover:underline`}
                        >
                          {row.ok ? (isFa ? "آماده" : "Ready") : isFa ? "نیاز به تنظیم" : "Configure"}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Live Bots & Arena Snapshot */}
                <div className="bg-rm-surface border border-rm-border rounded-xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-bold text-rm-ink">
                      {isFa ? "خلاصه زنده آرنا و ربات‌ها" : "Live Arena & Bots Snapshot"}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setSection("bots")}
                      className="text-[11px] font-semibold text-rm-accent hover:underline whitespace-nowrap"
                    >
                      {isFa ? "مدیریت کامل" : "Full Control"}
                    </button>
                  </div>
                  <div className="divide-y divide-rm-border text-xs">
                    {overview.bots.arenaProfiles.map((p) => (
                      <div key={p.profileId} className="py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-rm-ink">
                            {isFa ? p.labelFa : p.labelEn}
                            <span className="text-[11px] font-normal text-rm-subtle ms-2 font-mono tabular-nums">
                              Gen #{p.generation} · {p.botCount} {isFa ? "بات" : "bots"}
                            </span>
                          </div>
                          <div className="text-[11px] text-rm-muted truncate">
                            {isFa ? "برتر:" : "Top:"} {p.topBotName}{" "}
                            <span
                              className={`font-mono tabular-nums font-semibold ${
                                p.topBotReturnPct >= 0 ? "text-rm-jade" : "text-rm-crimson"
                              }`}
                            >
                              ({p.topBotReturnPct >= 0 ? "+" : ""}
                              {p.topBotReturnPct.toFixed(2)}%)
                            </span>
                          </div>
                        </div>
                        <span
                          className={`text-[11px] font-semibold whitespace-nowrap ${
                            p.paused ? "text-rm-amber" : "text-rm-jade"
                          }`}
                        >
                          {p.paused ? (isFa ? "متوقف" : "Paused") : isFa ? "فعال" : "Running"}
                        </span>
                      </div>
                    ))}
                    <div className="py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-rm-ink">
                          AAT · FVG · {isFa ? "مغزهای عصبی" : "Neural Brains"}
                        </div>
                        <div className="text-[11px] text-rm-muted font-mono tabular-nums">
                          AAT {overview.bots.aat.primaryPaused ? "PAUSED" : "LIVE"} · FVG{" "}
                          {overview.bots.fvg.primaryEnabled ? "ON" : "OFF"} ·{" "}
                          {overview.bots.brains.totalSpecialists} {isFa ? "مدل ذخیره شده" : "saved brains"}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSection("ai")}
                        className="text-[11px] font-semibold text-rm-accent hover:underline whitespace-nowrap"
                      >
                        {isFa ? "آموزش AI" : "Train AI"}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ======================== 2. USERS & APPROVALS ======================== */}
          {section === "users" && (
            <div className="space-y-4">
              {/* Pending Login Approvals Queue */}
              <div className="bg-rm-surface border border-rm-border rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-rm-amber shrink-0" />
                    <h2 className="text-sm font-bold text-rm-ink">
                      {isFa ? "صف تایید درخواست‌های ورود اعضا" : "Pending Member Login Approvals"}
                    </h2>
                    <span className="font-mono tabular-nums text-xs text-rm-muted">
                      ({pendingActiveCount})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void refreshUsersAndPending()}
                    className="inline-flex items-center gap-1 text-xs font-medium text-rm-muted hover:text-rm-ink"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {isFa ? "بروزرسانی" : "Refresh"}
                  </button>
                </div>

                {pendingLogins.length === 0 ? (
                  <p className="text-xs text-rm-muted py-2">
                    {isFa ? "در حال حاضر هیچ درخواست ورود در صف انتظار نیست." : "No pending login requests at the moment."}
                  </p>
                ) : (
                  <div className="divide-y divide-rm-border">
                    {pendingLogins.map((req) => {
                      const highlighted = highlightRequestId === req.requestId;
                      const busy = busyApprovalId === req.requestId;
                      return (
                        <div
                          key={req.requestId}
                          className={`py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                            highlighted ? "bg-rm-amber/10 -mx-2 px-2 rounded-lg" : ""
                          }`}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap text-xs">
                              <span className="font-bold text-rm-ink">{req.username}</span>
                              <span className="text-rm-subtle">·</span>
                              <span className="font-mono text-rm-body">{req.email}</span>
                              <span className="text-rm-subtle">·</span>
                              <span className="font-mono tabular-nums text-[11px] text-rm-muted">
                                {formatDateShort(req.createdAtMs, isFa)}
                              </span>
                            </div>
                            <div className="text-[11px] text-rm-subtle font-mono truncate">
                              IP: {req.ip} · {req.userAgent}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {req.approved ? (
                              <span className="text-xs font-semibold text-rm-jade">
                                {isFa ? "تایید شده (در انتظار کد OTP)" : "Approved (Awaiting OTP)"}
                              </span>
                            ) : req.rejected ? (
                              <span className="text-xs font-semibold text-rm-crimson">
                                {isFa ? "رد شده" : "Rejected"}
                              </span>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleApproveLogin(req.requestId)}
                                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-rm-jade text-white text-xs font-semibold hover:opacity-90 whitespace-nowrap"
                                >
                                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                                  {isFa ? "تایید و ارسال کد" : "Approve & Send OTP"}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleRejectLogin(req.requestId)}
                                  className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-rm-crimson/40 text-rm-crimson text-xs font-semibold hover:bg-rm-crimson/10 whitespace-nowrap"
                                >
                                  <X className="w-3.5 h-3.5" />
                                  {isFa ? "رد" : "Reject"}
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Users Directory + Create User */}
              <div className="bg-rm-surface border border-rm-border rounded-xl p-4 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-rm-ink">
                      {isFa ? "مدیریت حساب‌های کاربری و سطوح دسترسی" : "User Accounts & Roles"}
                    </h2>
                    <p className="text-xs text-rm-muted mt-0.5">
                      {isFa
                        ? "ایجاد کاربر، تغییر نقش (ادمین/عضو)، تعلیق فوری، بازنشانی رمز عبور و حذف حساب"
                        : "Create users, switch admin/member roles, suspend access, reset passwords, or remove accounts"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCreateUser((v) => !v)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-rm-accent text-rm-accent-contrast text-xs font-semibold whitespace-nowrap self-start sm:self-auto"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    {showCreateUser
                      ? isFa
                        ? "بستن فرم"
                        : "Close Form"
                      : isFa
                      ? "افزودن کاربر جدید"
                      : "Add User"}
                  </button>
                </div>

                {showCreateUser && (
                  <form
                    onSubmit={handleCreateUser}
                    className="p-3.5 rounded-lg bg-rm-elevated border border-rm-border grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
                  >
                    <label className="space-y-1 text-xs">
                      <span className="text-rm-muted font-medium">{isFa ? "نام کاربری" : "Username"}</span>
                      <input
                        type="text"
                        required
                        value={newUsername}
                        onChange={(e) => setNewUsername(e.target.value)}
                        placeholder="trader01"
                        className="w-full h-9 px-3 rounded-lg bg-rm-surface border border-rm-border text-rm-ink text-xs focus:outline-none focus:border-rm-accent"
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-rm-muted font-medium">{isFa ? "ایمیل (برای کد OTP)" : "Email (for OTP)"}</span>
                      <input
                        type="email"
                        required
                        value={newEmail}
                        onChange={(e) => setNewEmail(e.target.value)}
                        placeholder="user@domain.com"
                        className="w-full h-9 px-3 rounded-lg bg-rm-surface border border-rm-border text-rm-ink text-xs focus:outline-none focus:border-rm-accent"
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-rm-muted font-medium">{isFa ? "نام نمایشی" : "Display Name"}</span>
                      <input
                        type="text"
                        value={newDisplayName}
                        onChange={(e) => setNewDisplayName(e.target.value)}
                        placeholder={isFa ? "نام کامل" : "Full Name"}
                        className="w-full h-9 px-3 rounded-lg bg-rm-surface border border-rm-border text-rm-ink text-xs focus:outline-none focus:border-rm-accent"
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-rm-muted font-medium">{isFa ? "رمز عبور (حداقل ۶ کاراکتر)" : "Password (min 6 chars)"}</span>
                      <input
                        type="password"
                        required
                        minLength={6}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className="w-full h-9 px-3 rounded-lg bg-rm-surface border border-rm-border text-rm-ink text-xs focus:outline-none focus:border-rm-accent"
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="text-rm-muted font-medium">{isFa ? "نقش کاربری" : "Role"}</span>
                      <select
                        value={newRole}
                        onChange={(e) => setNewRole(e.target.value as AuthRole)}
                        className="w-full h-9 px-3 rounded-lg bg-rm-surface border border-rm-border text-rm-ink text-xs focus:outline-none focus:border-rm-accent"
                      >
                        <option value="member">{isFa ? "عضو (Member)" : "Member"}</option>
                        <option value="admin">{isFa ? "ادمین کل (Admin)" : "Admin"}</option>
                      </select>
                    </label>
                    <div className="flex items-end">
                      <button
                        type="submit"
                        disabled={creatingUser}
                        className="w-full inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-lg bg-rm-accent text-rm-accent-contrast text-xs font-semibold"
                      >
                        {creatingUser ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                        {isFa ? "ایجاد کاربر" : "Create Account"}
                      </button>
                    </div>
                  </form>
                )}

                {/* Search & Filter Controls */}
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-rm-subtle absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                    <input
                      type="text"
                      value={userSearch}
                      onChange={(e) => setUserSearch(e.target.value)}
                      placeholder={isFa ? "جستجو بر اساس نام کاربری، ایمیل یا نام..." : "Search username, email, display name..."}
                      className="w-full h-9 ps-9 pe-3 rounded-lg bg-rm-elevated border border-rm-border text-xs text-rm-ink focus:outline-none focus:border-rm-accent"
                    />
                  </div>
                  <select
                    value={userRoleFilter}
                    onChange={(e) => setUserRoleFilter(e.target.value as "all" | AuthRole)}
                    className="h-9 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs text-rm-ink"
                  >
                    <option value="all">{isFa ? "همه نقش‌ها" : "All Roles"}</option>
                    <option value="admin">{isFa ? "فقط ادمین‌ها" : "Admins Only"}</option>
                    <option value="member">{isFa ? "فقط اعضا" : "Members Only"}</option>
                  </select>
                  <select
                    value={userStatusFilter}
                    onChange={(e) => setUserStatusFilter(e.target.value as "all" | "active" | "paused")}
                    className="h-9 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs text-rm-ink"
                  >
                    <option value="all">{isFa ? "همه وضعیت‌ها" : "All Status"}</option>
                    <option value="active">{isFa ? "فعال" : "Active"}</option>
                    <option value="paused">{isFa ? "مسدود شده" : "Suspended"}</option>
                  </select>
                </div>

                {/* Users Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-rm-border text-rm-subtle text-start">
                        <th className="py-2 px-2 font-semibold text-start">{isFa ? "کاربر" : "User"}</th>
                        <th className="py-2 px-2 font-semibold text-start">{isFa ? "نقش" : "Role"}</th>
                        <th className="py-2 px-2 font-semibold text-start">{isFa ? "وضعیت" : "Status"}</th>
                        <th className="py-2 px-2 font-semibold text-start">{isFa ? "آخرین ورود" : "Last Login"}</th>
                        <th className="py-2 px-2 font-semibold text-end">{isFa ? "عملیات" : "Actions"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rm-border">
                      {filteredUsers.map((u) => {
                        const isSelf = currentUserId === u.userId;
                        const busy = busyUserId === u.userId;
                        return (
                          <React.Fragment key={u.userId}>
                            <tr className="hover:bg-rm-elevated/40">
                              <td className="py-2.5 px-2">
                                <div className="font-semibold text-rm-ink flex items-center gap-1.5">
                                  <span>{u.displayName}</span>
                                  {isSelf && (
                                    <span className="text-[10px] text-rm-accent font-mono">
                                      ({isFa ? "شما" : "You"})
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono text-rm-subtle">
                                  @{u.username} · {u.email}
                                </div>
                              </td>
                              <td className="py-2.5 px-2">
                                <select
                                  disabled={isSelf || busy}
                                  value={u.role}
                                  onChange={(e) => void handleChangeUserRole(u, e.target.value as AuthRole)}
                                  className="h-7 px-2 rounded bg-rm-elevated border border-rm-border text-[11px] font-semibold text-rm-ink disabled:opacity-60"
                                >
                                  <option value="member">{isFa ? "عضو" : "Member"}</option>
                                  <option value="admin">{isFa ? "ادمین" : "Admin"}</option>
                                </select>
                              </td>
                              <td className="py-2.5 px-2">
                                <span
                                  className={`font-semibold ${
                                    u.active ? "text-rm-jade" : "text-rm-crimson"
                                  }`}
                                >
                                  {u.active ? (isFa ? "فعال" : "Active") : isFa ? "مسدود" : "Suspended"}
                                </span>
                              </td>
                              <td className="py-2.5 px-2 font-mono tabular-nums text-[11px] text-rm-muted whitespace-nowrap">
                                {formatDateShort(u.lastLoginAt, isFa)}
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setResetPwdUserId(resetPwdUserId === u.userId ? null : u.userId);
                                      setResetPwdValue("");
                                    }}
                                    title={isFa ? "تغییر رمز عبور" : "Reset Password"}
                                    className="h-7 px-2 rounded border border-rm-border text-[11px] text-rm-body hover:text-rm-ink inline-flex items-center gap-1 whitespace-nowrap"
                                  >
                                    <KeyRound className="w-3 h-3" />
                                    {isFa ? "رمز" : "Pwd"}
                                  </button>

                                  {!isSelf && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleToggleUserActive(u)}
                                        className="h-7 px-2 rounded border border-rm-border text-[11px] text-rm-body hover:text-rm-ink inline-flex items-center gap-1 whitespace-nowrap"
                                      >
                                        {u.active ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                                        {u.active ? (isFa ? "تعلیق" : "Suspend") : isFa ? "فعال" : "Enable"}
                                      </button>

                                      {confirmDeleteUserId === u.userId ? (
                                        <div className="inline-flex items-center gap-1">
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() => void handleDeleteUser(u)}
                                            className="h-7 px-2 rounded bg-rm-crimson text-white text-[11px] font-semibold whitespace-nowrap"
                                          >
                                            {isFa ? "تایید حذف" : "Confirm"}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteUserId(null)}
                                            className="h-7 px-1.5 rounded border border-rm-border text-[11px] text-rm-muted"
                                          >
                                            <X className="w-3 h-3" />
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() => setConfirmDeleteUserId(u.userId)}
                                          title={isFa ? "حذف کاربر" : "Delete User"}
                                          className="h-7 px-2 rounded border border-rm-crimson/30 text-rm-crimson hover:bg-rm-crimson/10"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                        </button>
                                      )}
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>

                            {resetPwdUserId === u.userId && (
                              <tr className="bg-rm-elevated/60">
                                <td colSpan={5} className="p-2.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-[11px] font-medium text-rm-muted">
                                      {isFa ? `رمز جدید برای ${u.username}:` : `New password for ${u.username}:`}
                                    </span>
                                    <input
                                      type="password"
                                      value={resetPwdValue}
                                      onChange={(e) => setResetPwdValue(e.target.value)}
                                      placeholder={isFa ? "حداقل ۶ کاراکتر" : "Min 6 characters"}
                                      className="h-8 px-2.5 rounded bg-rm-surface border border-rm-border text-xs text-rm-ink w-52"
                                    />
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleResetUserPassword(u)}
                                      className="h-8 px-3 rounded bg-rm-accent text-rm-accent-contrast text-xs font-semibold whitespace-nowrap"
                                    >
                                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : isFa ? "ذخیره رمز جدید" : "Save Password"}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setResetPwdUserId(null)}
                                      className="h-8 px-2.5 rounded border border-rm-border text-xs text-rm-muted"
                                    >
                                      {isFa ? "انصراف" : "Cancel"}
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                  {filteredUsers.length === 0 && (
                    <p className="text-center text-xs text-rm-muted py-6">
                      {isFa ? "هیچ کاربری با این فیلتر پیدا نشد." : "No users match the current filter."}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ======================== 3. EMAIL MANAGEMENT ======================== */}
          {section === "emails" && config && (
            <AdminEmailSection
              lang={lang}
              config={config}
              onChangeConfig={setConfig}
              onSaveConfig={handleSaveConfig}
              savingConfig={savingConfig}
              emailLogs={emailLogs}
              smtpStatus={smtpStatus}
              users={users}
              onRefreshEmails={refreshEmails}
              onNotifyBanner={showBanner}
            />
          )}

          {/* ======================== 4. NOTIFICATIONS & ANNOUNCEMENTS ======================== */}
          {section === "notifications" && config && overview && (
            <AdminNotificationsSection
              lang={lang}
              config={config}
              onChangeConfig={setConfig}
              onSaveConfig={handleSaveConfig}
              savingConfig={savingConfig}
              announcements={announcements}
              telegramConfigured={overview.integrations.telegramConfigured}
              smtpConfigured={overview.integrations.smtpConfigured}
              onRefreshNotifications={refreshNotifications}
              onRuntimeChanged={onRuntimeConfigUpdated}
              onNotifyBanner={showBanner}
            />
          )}

          {/* ======================== 5. SITE SETTINGS & MODULES ======================== */}
          {section === "site" && config && (
            <AdminSiteSettingsSection
              lang={lang}
              config={config}
              onChangeConfig={setConfig}
              onSaveConfig={handleSaveConfig}
              onResetConfig={handleResetConfig}
              savingConfig={savingConfig}
            />
          )}

          {/* ======================== 6. BOTS & ARENA ======================== */}
          {section === "bots" && (
            <AdminBotsSection
              lang={lang}
              bots={bots}
              onUpdateBots={(next) => {
                setBots(next);
                setOverview((prev) => (prev ? { ...prev, bots: next } : prev));
              }}
              onRefreshBots={refreshBots}
              onNotifyBanner={showBanner}
            />
          )}

          {/* ======================== 7. AI & NEURAL BRAINS ======================== */}
          {section === "ai" && config && overview && (
            <AdminAiSection
              lang={lang}
              config={config}
              onChangeConfig={setConfig}
              onSaveConfig={handleSaveConfig}
              savingConfig={savingConfig}
              bots={bots}
              geminiConfigured={overview.integrations.geminiConfigured}
              onUpdateBots={(next) => {
                setBots(next);
                setOverview((prev) => (prev ? { ...prev, bots: next } : prev));
              }}
              onNotifyBanner={showBanner}
            />
          )}

          {/* ======================== 8. STORAGE, SYNC & BACKUP ======================== */}
          {section === "storage" && overview && config && (
            <div className="space-y-4">
              <div className="bg-rm-surface border border-rm-border rounded-xl p-4 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-rm-ink">
                      {isFa ? "موتور ذخیره‌سازی، هماهنگ‌سازی و سهمیه نوشتن" : "Storage Engine, Checkpoints & Write Quota"}
                    </h2>
                    <p className="text-xs text-rm-muted mt-0.5 font-mono">
                      Backend: {overview.storage.backend}
                      {overview.storage.notice ? ` · ${overview.storage.notice}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={handleForceFlush}
                      disabled={busyGlobal !== null}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-rm-accent text-rm-accent-contrast text-xs font-semibold whitespace-nowrap"
                    >
                      {busyGlobal === "flush" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Database className="w-3.5 h-3.5" />}
                      {isFa ? "ذخیره فوری کل حافظه" : "Force Flush All"}
                    </button>
                    <button
                      type="button"
                      onClick={handleWakeAllEngines}
                      disabled={busyGlobal !== null}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs font-semibold text-rm-ink whitespace-nowrap"
                    >
                      {busyGlobal === "wake" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5 text-rm-amber" />}
                      {isFa ? "اجرای چرخه همه موتورها" : "Wake All Engines"}
                    </button>
                  </div>
                </div>

                {/* Checkpoint Coordinator Status */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { key: "ML", dirty: overview.storage.checkpoint.isDirty.ml, count: overview.storage.checkpoint.dirtyCounts.ml },
                    { key: "Arena", dirty: overview.storage.checkpoint.isDirty.arena, count: overview.storage.checkpoint.isDirty.arena ? 1 : 0 },
                    { key: "AAT", dirty: overview.storage.checkpoint.isDirty.aat, count: overview.storage.checkpoint.dirtyCounts.aat },
                    { key: "FVG", dirty: overview.storage.checkpoint.isDirty.fvg, count: overview.storage.checkpoint.dirtyCounts.fvg },
                  ].map((cp) => (
                    <div key={cp.key} className="p-3 rounded-lg bg-rm-elevated border border-rm-border">
                      <div className="text-[11px] font-semibold text-rm-muted">{cp.key} Checkpoint</div>
                      <div className={`mt-1 text-sm font-bold ${cp.dirty ? "text-rm-amber" : "text-rm-jade"}`}>
                        {cp.dirty
                          ? isFa
                            ? `در انتظار ذخیره (${cp.count})`
                            : `Dirty (${cp.count})`
                          : isFa
                          ? "همگام‌سازی شده"
                          : "Synced"}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="text-xs text-rm-muted font-mono tabular-nums flex flex-wrap gap-x-4 gap-y-1">
                  <span>
                    {isFa ? "کل دفعات ذخیره:" : "Total flushes:"} {overview.storage.checkpoint.totalFlushes}
                  </span>
                  <span>
                    {isFa ? "بازه خودکار:" : "Interval:"} {Math.round(overview.storage.checkpoint.intervalMs / 60000)}m
                  </span>
                  <span>
                    {isFa ? "آخرین ذخیره:" : "Last flush:"}{" "}
                    {formatDateShort(overview.storage.checkpoint.lastFlushAtUtc, isFa)}
                  </span>
                </div>

                {/* Firestore Write-Guard stats if available */}
                {overview.storage.writeGuard && (
                  <div className="pt-3 border-t border-rm-border space-y-2.5">
                    <div className="text-xs font-bold text-rm-ink">
                      {isFa ? "محافظ سهمیه نوشتن دیتابیس (Write-Guard)" : "Database Write-Guard Quota"}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div className="space-y-1">
                        <div className="flex justify-between font-mono tabular-nums">
                          <span className="text-rm-muted">{isFa ? "نوشتن روزانه کل" : "Daily Total Writes"}</span>
                          <span className="text-rm-ink font-semibold">
                            {overview.storage.writeGuard.dailyWrites} / {overview.storage.writeGuard.dailyHardLimit}
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-rm-elevated overflow-hidden">
                          <div
                            className="h-full bg-rm-accent transition-all"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.round(
                                  (overview.storage.writeGuard.dailyWrites /
                                    Math.max(1, overview.storage.writeGuard.dailyHardLimit)) *
                                    100
                                )
                              )}%`,
                            }}
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between font-mono tabular-nums">
                          <span className="text-rm-muted">{isFa ? "نوشتن چک‌پوینت روزانه" : "Daily Checkpoint Writes"}</span>
                          <span className="text-rm-ink font-semibold">
                            {overview.storage.writeGuard.dailyCheckpointWrites} /{" "}
                            {overview.storage.writeGuard.dailyCheckpointLimit}
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-rm-elevated overflow-hidden">
                          <div
                            className="h-full bg-rm-jade transition-all"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.round(
                                  (overview.storage.writeGuard.dailyCheckpointWrites /
                                    Math.max(1, overview.storage.writeGuard.dailyCheckpointLimit)) *
                                    100
                                )
                              )}%`,
                            }}
                          />
                        </div>
                      </div>
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-rm-subtle">
                      {isFa ? "نوشتن دقیقه اخیر:" : "Last minute:"} {overview.storage.writeGuard.minuteWrites}/
                      {overview.storage.writeGuard.minuteBurstLimit} ·{" "}
                      {isFa ? "محدودشده:" : "Throttled:"} {overview.storage.writeGuard.throttledCount} · UTC Day:{" "}
                      {overview.storage.writeGuard.dayUtc}
                    </div>
                  </div>
                )}
              </div>

              {/* Config Backup & Factory Reset */}
              <div className="bg-rm-surface border border-rm-border rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-rm-ink">
                    {isFa ? "پشتیبان‌گیری و بازنشانی تنظیمات کل سایت" : "Site Configuration Backup & Reset"}
                  </h3>
                  <p className="text-xs text-rm-muted mt-0.5">
                    {isFa
                      ? `آخرین ویرایش: ${formatDateShort(config.updatedAtUtc, true)} توسط ${config.updatedBy}`
                      : `Last modified: ${formatDateShort(config.updatedAtUtc, false)} by ${config.updatedBy}`}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={handleExportConfigJson}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs font-semibold text-rm-ink whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {isFa ? "خروجی JSON" : "Export JSON"}
                  </button>

                  {confirmResetConfig ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={savingConfig}
                        onClick={() => void handleResetConfig()}
                        className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-rm-crimson text-white text-xs font-semibold whitespace-nowrap"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        {isFa ? "تایید بازنشانی کارخانه" : "Confirm Factory Reset"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmResetConfig(false)}
                        className="h-8 px-2.5 rounded-lg border border-rm-border text-xs text-rm-muted"
                      >
                        {isFa ? "انصراف" : "Cancel"}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmResetConfig(true)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-rm-crimson/40 text-rm-crimson text-xs font-semibold hover:bg-rm-crimson/10 whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {isFa ? "بازنشانی پیش‌فرض" : "Factory Reset"}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ======================== 9. SECURITY, SESSIONS & AUDIT LOG ======================== */}
          {section === "security" && (
            <div className="space-y-4">
              {/* Active Sessions */}
              <div className="bg-rm-surface border border-rm-border rounded-xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-rm-ink">
                      {isFa ? "نشست‌های فعال کاربران (Active Sessions)" : "Active User Sessions"}
                    </h2>
                    <p className="text-xs text-rm-muted mt-0.5">
                      {isFa
                        ? "مشاهده و ابطال آنی نشست‌های باز در سراسر سیستم"
                        : "Inspect and immediately revoke open sessions across the site"}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busySecurityKey !== null || sessions.length <= 1}
                    onClick={() => void handleRevokeOtherSessions()}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-rm-crimson/40 text-rm-crimson text-xs font-semibold hover:bg-rm-crimson/10 disabled:opacity-50 whitespace-nowrap"
                  >
                    {busySecurityKey === "ses:others" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Lock className="w-3.5 h-3.5" />
                    )}
                    {isFa ? "خروج همه نشست‌های دیگر" : "Revoke All Other Sessions"}
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-rm-border text-rm-subtle">
                        <th className="py-2 px-2 text-start font-semibold">{isFa ? "کاربر" : "User"}</th>
                        <th className="py-2 px-2 text-start font-semibold">{isFa ? "شناسه نشست" : "Session"}</th>
                        <th className="py-2 px-2 text-start font-semibold">{isFa ? "شروع" : "Created"}</th>
                        <th className="py-2 px-2 text-start font-semibold">{isFa ? "انقضا" : "Expires"}</th>
                        <th className="py-2 px-2 text-end font-semibold">{isFa ? "عملیات" : "Action"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rm-border">
                      {sessions.map((s) => (
                        <tr key={s.sid} className="hover:bg-rm-elevated/40">
                          <td className="py-2 px-2">
                            <div className="font-semibold text-rm-ink">
                              {s.displayName}{" "}
                              <span className="text-[11px] font-mono text-rm-subtle">({s.role})</span>
                              {s.isCurrent && (
                                <span className="ms-1.5 text-[10px] font-bold text-rm-jade">
                                  · {isFa ? "نشست فعلی" : "Current"}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-rm-subtle">
                              @{s.username} · {s.email}
                            </div>
                          </td>
                          <td className="py-2 px-2 font-mono text-[11px] text-rm-muted">{s.sidPrefix}…</td>
                          <td className="py-2 px-2 font-mono tabular-nums text-[11px] text-rm-muted whitespace-nowrap">
                            {formatDateShort(s.createdAtMs, isFa)}
                          </td>
                          <td className="py-2 px-2 font-mono tabular-nums text-[11px] text-rm-muted whitespace-nowrap">
                            {formatDateShort(s.expiresAtMs, isFa)}
                          </td>
                          <td className="py-2 px-2 text-end">
                            <button
                              type="button"
                              disabled={s.isCurrent || busySecurityKey !== null}
                              onClick={() => void handleRevokeSession(s.sid)}
                              className="h-7 px-2.5 rounded border border-rm-crimson/40 text-rm-crimson text-[11px] font-semibold hover:bg-rm-crimson/10 disabled:opacity-40 whitespace-nowrap"
                            >
                              {isFa ? "ابطال" : "Revoke"}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {sessions.length === 0 && (
                    <p className="text-center text-xs text-rm-muted py-4">
                      {isFa ? "نشست فعالی ثبت نشده است." : "No active sessions found."}
                    </p>
                  )}
                </div>
              </div>

              {/* Brute-Force Lockouts */}
              <div className="bg-rm-surface border border-rm-border rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Unlock className="w-4 h-4 text-rm-amber" />
                    <h2 className="text-sm font-bold text-rm-ink">
                      {isFa ? "قفل‌های ضد حمله بروت‌فورس (Lockouts)" : "Active Brute-Force Lockouts"}
                    </h2>
                  </div>
                  {lockouts.length > 0 && (
                    <button
                      type="button"
                      disabled={busySecurityKey !== null}
                      onClick={() => void handleClearAllLockouts()}
                      className="h-8 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs font-semibold text-rm-ink whitespace-nowrap"
                    >
                      {isFa ? "رفع همه قفل‌ها" : "Clear All Lockouts"}
                    </button>
                  )}
                </div>

                {lockouts.length === 0 ? (
                  <p className="text-xs text-rm-muted">
                    {isFa ? "هیچ IP یا نام کاربری در حال حاضر قفل نشده است." : "No active login lockouts."}
                  </p>
                ) : (
                  <div className="divide-y divide-rm-border text-xs">
                    {lockouts.map((l) => (
                      <div key={l.keyHash} className="py-2.5 flex items-center justify-between gap-2">
                        <div className="font-mono tabular-nums text-[11px] text-rm-body">
                          <span className="font-semibold text-rm-ink">{l.keyHash.slice(0, 14)}…</span> ·{" "}
                          {l.failures} {isFa ? "تلاش ناموفق" : "failures"} · Lv.{l.lockoutLevel} ·{" "}
                          <span className="text-rm-amber">{l.retryAfterSec}s</span>
                        </div>
                        <button
                          type="button"
                          disabled={busySecurityKey !== null}
                          onClick={() => void handleClearLockout(l.keyHash)}
                          className="h-7 px-2.5 rounded bg-rm-elevated border border-rm-border text-[11px] font-semibold text-rm-ink whitespace-nowrap"
                        >
                          {isFa ? "رفع قفل" : "Unlock"}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Chronological Admin Audit Log */}
              <div className="bg-rm-surface border border-rm-border rounded-xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Activity className="w-4 h-4 text-rm-accent" />
                    <h2 className="text-sm font-bold text-rm-ink">
                      {isFa ? "گزارش جامع عملیات ادمین (Audit Log)" : "Chronological Admin Audit Log"}
                    </h2>
                    <span className="font-mono tabular-nums text-xs text-rm-subtle">
                      ({filteredAuditLogs.length})
                    </span>
                  </div>

                  {confirmClearAudit ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busySecurityKey !== null}
                        onClick={() => void handleClearAuditLogs()}
                        className="h-8 px-3 rounded-lg bg-rm-crimson text-white text-xs font-semibold whitespace-nowrap"
                      >
                        {isFa ? "تایید پاکسازی لاگ" : "Confirm Clear"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearAudit(false)}
                        className="h-8 px-2.5 rounded-lg border border-rm-border text-xs text-rm-muted"
                      >
                        {isFa ? "انصراف" : "Cancel"}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClearAudit(true)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-rm-border text-xs text-rm-muted hover:text-rm-crimson whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {isFa ? "پاکسازی تاریخچه" : "Clear History"}
                    </button>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-rm-subtle absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                    <input
                      type="text"
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                      placeholder={isFa ? "جستجو در رویدادها، ادمین یا شرح عملیات..." : "Search actor, action, target, summary..."}
                      className="w-full h-9 ps-9 pe-3 rounded-lg bg-rm-elevated border border-rm-border text-xs text-rm-ink"
                    />
                  </div>
                  <select
                    value={auditCategory}
                    onChange={(e) => setAuditCategory(e.target.value as "all" | AuditLogCategory)}
                    className="h-9 px-3 rounded-lg bg-rm-elevated border border-rm-border text-xs text-rm-ink"
                  >
                    <option value="all">{isFa ? "همه دسته‌ها" : "All Categories"}</option>
                    <option value="users">users</option>
                    <option value="auth">auth</option>
                    <option value="email">email</option>
                    <option value="notifications">notifications</option>
                    <option value="site_config">site_config</option>
                    <option value="bots">bots</option>
                    <option value="ai">ai</option>
                    <option value="storage">storage</option>
                    <option value="security">security</option>
                  </select>
                </div>

                <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead className="sticky top-0 bg-rm-surface">
                      <tr className="border-b border-rm-border text-rm-subtle">
                        <th className="py-2 px-2 text-start font-semibold">{isFa ? "زمان" : "Time"}</th>
                        <th className="py-2 px-2 text-start font-semibold">{isFa ? "دسته" : "Category"}</th>
                        <th className="py-2 px-2 text-start font-semibold">{isFa ? "مجری" : "Actor"}</th>
                        <th className="py-2 px-2 text-start font-semibold">{isFa ? "شرح عملیات" : "Summary"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rm-border">
                      {filteredAuditLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-rm-elevated/40">
                          <td className="py-2 px-2 font-mono tabular-nums text-[11px] text-rm-subtle whitespace-nowrap">
                            {formatDateShort(log.timestampUtc, isFa)}
                          </td>
                          <td className="py-2 px-2 font-mono text-[11px] font-semibold text-rm-accent whitespace-nowrap">
                            {log.category}
                          </td>
                          <td className="py-2 px-2 font-mono text-[11px] text-rm-body whitespace-nowrap">
                            {log.actor}
                          </td>
                          <td className="py-2 px-2 text-rm-ink">
                            <span className="font-mono text-[11px] text-rm-muted me-1.5">[{log.action}]</span>
                            <span>{log.summary}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {filteredAuditLogs.length === 0 && (
                    <p className="text-center text-xs text-rm-muted py-6">
                      {isFa ? "رویدادی ثبت نشده است." : "No audit events recorded."}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
