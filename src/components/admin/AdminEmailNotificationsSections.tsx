import React, { useMemo, useState } from "react";
import {
  Mail,
  Send,
  Loader2,
  Trash2,
  Bell,
  Pin,
  PinOff,
  Power,
  Save,
  Search,
  CheckCircle2,
  AlertTriangle,
  Info,
  OctagonAlert,
  RefreshCw,
} from "lucide-react";
import type {
  AnnouncementAudience,
  AnnouncementSeverity,
  EmailAccent,
  EmailLogItem,
  SiteAdminConfig,
  SiteAnnouncement,
} from "../../lib/adminTypes";
import type { ManagedUser, SmtpStatus } from "../../lib/authApi";
import {
  clearEmailLogs,
  createAdminNotification,
  deleteAdminNotification,
  sendAdminCustomEmail,
  testAdminTelegram,
  updateAdminNotification,
} from "../../lib/adminApi";
import { testSmtpServer } from "../../lib/authApi";

/* ============================================================================
 * 1. EMAIL MANAGEMENT CENTER
 * ========================================================================== */

interface AdminEmailSectionProps {
  lang: "en" | "fa";
  config: SiteAdminConfig;
  onChangeConfig: (next: SiteAdminConfig) => void;
  onSaveConfig: (next?: SiteAdminConfig) => Promise<void>;
  savingConfig: boolean;
  emailLogs: EmailLogItem[];
  smtpStatus: SmtpStatus | null;
  users: ManagedUser[];
  onRefreshEmails: () => Promise<void>;
  onNotifyBanner: (type: "ok" | "err", text: string) => void;
}

const TEMPLATE_KEYS: Array<{
  key: keyof SiteAdminConfig["email"]["templates"];
  labelFa: string;
  labelEn: string;
  varsHint: string;
}> = [
  {
    key: "admin_login_notice",
    labelFa: "اعلان درخواست ورود عضو به ادمین",
    labelEn: "Admin Login Approval Notice",
    varsHint: "{{username}}, {{email}}",
  },
  {
    key: "user_otp",
    labelFa: "کد ۶ رقمی تایید ورود (OTP)",
    labelEn: "User 6-Digit OTP Email",
    varsHint: "{{username}}, {{otpCode}}",
  },
  {
    key: "arena_alert",
    labelFa: "هشدارهای آرنای معاملاتی",
    labelEn: "Trading Arena Alerts",
    varsHint: "{{title}}",
  },
  {
    key: "fvg_signal",
    labelFa: "سیگنال‌های بااطمینان ربات FVG",
    labelEn: "High-Confidence FVG Signals",
    varsHint: "{{title}}",
  },
  {
    key: "admin_broadcast",
    labelFa: "ایمیل‌های ارسالی و اطلاعیه مدیر",
    labelEn: "Admin Custom / Broadcast Emails",
    varsHint: "{{subject}}",
  },
];

export const AdminEmailSection: React.FC<AdminEmailSectionProps> = ({
  lang,
  config,
  onChangeConfig,
  onSaveConfig,
  savingConfig,
  emailLogs,
  smtpStatus,
  users,
  onRefreshEmails,
  onNotifyBanner,
}) => {
  const isFa = lang === "fa";

  // SMTP quick test
  const [testEmail, setTestEmail] = useState("");
  const [testingSmtp, setTestingSmtp] = useState(false);

  // Composer state
  const [targetMode, setTargetMode] = useState<
    "single" | "user" | "all_users" | "all_members" | "all_admins"
  >("single");
  const [customEmail, setCustomEmail] = useState("");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [subject, setSubject] = useState("");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [accent, setAccent] = useState<EmailAccent>("amber");
  const [sendingEmail, setSendingEmail] = useState(false);

  // Template editor state
  const [activeTplKey, setActiveTplKey] =
    useState<keyof SiteAdminConfig["email"]["templates"]>("admin_broadcast");

  // Logs filter
  const [logSearch, setLogSearch] = useState("");
  const [logStatusFilter, setLogStatusFilter] = useState<"all" | "sent" | "failed" | "skipped">("all");
  const [clearingLogs, setClearingLogs] = useState(false);

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return emailLogs.filter((item) => {
      if (logStatusFilter !== "all" && item.status !== logStatusFilter) return false;
      if (!q) return true;
      return (
        item.to.toLowerCase().includes(q) ||
        item.subject.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.error || "").toLowerCase().includes(q)
      );
    });
  }, [emailLogs, logSearch, logStatusFilter]);

  const activeTemplate = config.email.templates[activeTplKey];

  const handleTestSmtp = async () => {
    setTestingSmtp(true);
    try {
      const res = await testSmtpServer(testEmail.trim() || undefined);
      if (res.ok) {
        onNotifyBanner(
          "ok",
          isFa ? "اتصال و ارسال تست ایمیل با موفقیت انجام شد." : "SMTP test verified and dispatched."
        );
      } else {
        onNotifyBanner("err", res.error || (isFa ? "خطا در تست سرور ایمیل." : "SMTP test failed."));
      }
      await onRefreshEmails();
    } finally {
      setTestingSmtp(false);
    }
  };

  const handleSendCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    setSendingEmail(true);
    try {
      const res = await sendAdminCustomEmail({
        targetMode,
        customEmail: targetMode === "single" ? customEmail.trim() : undefined,
        userId: targetMode === "user" ? selectedUserId : undefined,
        subject: subject.trim(),
        title: title.trim() || subject.trim(),
        message: message.trim(),
        accent,
      });
      if (res.ok) {
        onNotifyBanner(
          "ok",
          isFa
            ? `ایمیل با موفقیت به ${res.sentCount} از ${res.totalAttempted} گیرنده ارسال شد.`
            : `Email dispatched to ${res.sentCount}/${res.totalAttempted} recipients.`
        );
        setSubject("");
        setTitle("");
        setMessage("");
      } else {
        onNotifyBanner(
          "err",
          res.errors?.[0] || (isFa ? "ارسال ایمیل با خطا مواجه شد." : "Email delivery failed.")
        );
      }
      await onRefreshEmails();
    } catch (err) {
      onNotifyBanner("err", err instanceof Error ? err.message : "Failed to send email.");
    } finally {
      setSendingEmail(false);
    }
  };

  const handleClearLogs = async () => {
    setClearingLogs(true);
    try {
      await clearEmailLogs();
      await onRefreshEmails();
      onNotifyBanner("ok", isFa ? "تاریخچه ارسال ایمیل پاک‌سازی شد." : "Email delivery log cleared.");
    } catch (err) {
      onNotifyBanner("err", err instanceof Error ? err.message : "Failed to clear logs.");
    } finally {
      setClearingLogs(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-section-emails">
      {/* Row 1: SMTP Transport & Global Email Controls */}
      <div className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-rm-border">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "پیکربندی و سیاست ارسال ایمیل کل سایت" : "Site-Wide Email Transport & Routing Policy"}
            </h3>
            <p className="text-xs text-rm-subtle mt-0.5 font-mono tabular-nums">
              {smtpStatus?.configured
                ? `${isFa ? "سرویس فعال:" : "Active:"} ${smtpStatus.host ?? "smtp"}:${smtpStatus.port ?? 587} · ${smtpStatus.from ?? "Market Radar"}`
                : isFa
                  ? "متغیرهای SMTP یا Webhook در سرور تنظیم نشده‌اند"
                  : "SMTP / Webhook environment secrets not configured"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="email"
              value={testEmail}
              onChange={(e) => setTestEmail(e.target.value)}
              placeholder={isFa ? "ایمیل مقصد تست..." : "Test recipient email..."}
              className="rounded-md border border-rm-border bg-rm-canvas px-3 py-1.5 text-xs text-rm-ink placeholder:text-rm-subtle w-48 focus:border-rm-accent focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleTestSmtp()}
              disabled={testingSmtp || !smtpStatus?.configured}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-ink hover:border-rm-accent disabled:opacity-50 whitespace-nowrap"
            >
              {testingSmtp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              <span>{isFa ? "ارسال ایمیل تست" : "Send Test Email"}</span>
            </button>
          </div>
        </div>

        {/* Global switches & overrides */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <label className="flex items-center justify-between gap-3 rounded-md border border-rm-border bg-rm-header px-3.5 py-2.5 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-rm-ink">
                {isFa ? "فعال‌سازی کل سیستم ایمیل" : "Master Email Dispatch"}
              </div>
              <div className="text-[11px] text-rm-subtle">
                {isFa ? "خاموش کردن همه ایمیل‌های خروجی" : "Pause or enable all outbound emails"}
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.email.masterEnabled}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  email: { ...config.email, masterEnabled: e.target.checked },
                })
              }
              className="h-4 w-4 accent-rm-accent"
            />
          </label>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "نام فرستنده (From Name)" : "Sender Display Name Override"}
            </label>
            <input
              type="text"
              value={config.email.fromNameOverride}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  email: { ...config.email, fromNameOverride: e.target.value },
                })
              }
              placeholder="Market Radar"
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "ایمیل دریافت اعلان‌های ادمین" : "Admin Alert Recipient Override"}
            </label>
            <input
              type="email"
              dir="ltr"
              value={config.email.notifyEmailOverride}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  email: { ...config.email, notifyEmailOverride: e.target.value },
                })
              }
              placeholder="admin@domain.com"
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
        </div>

        {/* Category Toggles */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {(
            [
              ["admin_login_notice", "اعلان ورود اعضا", "Member Login Notice"],
              ["user_otp", "کد ۶ رقمی OTP", "6-Digit OTP Codes"],
              ["arena_alert", "هشدارهای آرنا", "Arena Alerts"],
              ["fvg_signal", "سیگنال‌های FVG", "FVG Signals"],
              ["admin_broadcast", "ایمیل‌های مدیر", "Admin Broadcasts"],
            ] as const
          ).map(([catKey, faLabel, enLabel]) => (
            <label
              key={catKey}
              className="flex items-center justify-between gap-2 rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs cursor-pointer"
            >
              <span className="text-rm-body truncate">{isFa ? faLabel : enLabel}</span>
              <input
                type="checkbox"
                checked={config.email.categories[catKey]}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    email: {
                      ...config.email,
                      categories: {
                        ...config.email.categories,
                        [catKey]: e.target.checked,
                      },
                    },
                  })
                }
                className="accent-rm-accent"
              />
            </label>
          ))}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={savingConfig}
            onClick={() => void onSaveConfig()}
            className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-4 py-2 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap"
          >
            {savingConfig ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            <span>{isFa ? "ذخیره تنظیمات ایمیل" : "Save Email Settings"}</span>
          </button>
        </div>
      </div>

      {/* Row 2: Send Custom / Broadcast Email + Templates Editor */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Email Composer */}
        <form
          onSubmit={handleSendCustom}
          className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-3.5"
        >
          <div className="flex items-center justify-between border-b border-rm-border pb-3">
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "ارسال ایمیل مستقیم و گروهی (Composer)" : "Compose Direct or Broadcast Email"}
            </h3>
            <span className="text-[11px] text-rm-subtle">
              {isFa ? "ارسال آنی از سرور" : "Instant server dispatch"}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "گیرنده / مخاطب" : "Recipient Group"}
              </label>
              <select
                value={targetMode}
                onChange={(e) =>
                  setTargetMode(
                    e.target.value as "single" | "user" | "all_users" | "all_members" | "all_admins"
                  )
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
              >
                <option value="single">{isFa ? "آدرس ایمیل دلخواه" : "Specific Email Address"}</option>
                <option value="user">{isFa ? "یک کاربر ثبت‌شده" : "Specific Registered User"}</option>
                <option value="all_users">{isFa ? "همه کاربران فعال سایت" : "All Active Users"}</option>
                <option value="all_members">{isFa ? "همه اعضای عادی (Members)" : "All Active Members"}</option>
                <option value="all_admins">{isFa ? "همه مدیران (Admins)" : "All Active Admins"}</option>
              </select>
            </div>

            {targetMode === "single" ? (
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-rm-muted">
                  {isFa ? "ایمیل مقصد" : "Destination Email"}
                </label>
                <input
                  type="email"
                  dir="ltr"
                  required
                  value={customEmail}
                  onChange={(e) => setCustomEmail(e.target.value)}
                  placeholder="user@example.com"
                  className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono text-rm-ink focus:border-rm-accent focus:outline-none"
                />
              </div>
            ) : targetMode === "user" ? (
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-rm-muted">
                  {isFa ? "انتخاب کاربر" : "Select User"}
                </label>
                <select
                  required
                  value={selectedUserId}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                  className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
                >
                  <option value="">{isFa ? "انتخاب کنید..." : "Choose a user..."}</option>
                  {users.map((u) => (
                    <option key={u.userId} value={u.userId}>
                      {u.username} ({u.email})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-rm-muted">
                  {isFa ? "رنگ نوار بالای ایمیل" : "Email Header Accent"}
                </label>
                <select
                  value={accent}
                  onChange={(e) => setAccent(e.target.value as EmailAccent)}
                  className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
                >
                  <option value="amber">{isFa ? "طلایی / هشدار (Amber)" : "Amber"}</option>
                  <option value="emerald">{isFa ? "سبز / تایید (Emerald)" : "Emerald"}</option>
                  <option value="sky">{isFa ? "آبی / اطلاع‌رسانی (Sky)" : "Sky"}</option>
                  <option value="rose">{isFa ? "قرمز / فوری (Rose)" : "Rose"}</option>
                </select>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "موضوع ایمیل (Subject)" : "Email Subject"}
              </label>
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={isFa ? "مثلاً: اطلاعیه مهم آپدیت جدید رادار مارکت" : "e.g. Market Radar Platform Update"}
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "تیتر داخل ایمیل (اختیاری)" : "Email Heading (Optional)"}
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={isFa ? "تیتر اصلی کارت ایمیل" : "Main heading inside email body"}
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "متن پیام ایمیل" : "Email Message Body"}
            </label>
            <textarea
              required
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={isFa ? "متن پیام خود را اینجا بنویسید..." : "Write your message here..."}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none resize-y"
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-rm-subtle">
              {isFa ? "تمام ایمیل‌ها در تاریخچه ثبت می‌شوند." : "Every dispatch is recorded in delivery logs."}
            </span>
            <button
              type="submit"
              disabled={sendingEmail || !smtpStatus?.configured}
              className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-4 py-2 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap"
            >
              {sendingEmail ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
              <span>{isFa ? "ارسال ایمیل" : "Send Email"}</span>
            </button>
          </div>
        </form>

        {/* Email Templates Editor */}
        <div className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-3.5">
          <div className="flex items-center justify-between border-b border-rm-border pb-3">
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "ویرایشگر قالب‌های ایمیل خودکار" : "Automated Email Templates Editor"}
            </h3>
            <span className="text-[11px] font-mono text-rm-subtle">
              {TEMPLATE_KEYS.find((t) => t.key === activeTplKey)?.varsHint}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {TEMPLATE_KEYS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setActiveTplKey(t.key)}
                className={`rounded-md px-2.5 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  activeTplKey === t.key
                    ? "bg-rm-accent text-rm-accent-contrast"
                    : "border border-rm-border bg-rm-canvas text-rm-muted hover:text-rm-ink"
                }`}
              >
                {isFa ? t.labelFa : t.labelEn}
              </button>
            ))}
          </div>

          <div className="space-y-3 pt-1">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "قالب موضوع ایمیل (Subject Template)" : "Subject Template"}
              </label>
              <input
                type="text"
                value={activeTemplate.subjectTemplate}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    email: {
                      ...config.email,
                      templates: {
                        ...config.email.templates,
                        [activeTplKey]: { ...activeTemplate, subjectTemplate: e.target.value },
                      },
                    },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "تیتر اصلی ایمیل (Heading)" : "Header Title"}
              </label>
              <input
                type="text"
                value={activeTemplate.heading}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    email: {
                      ...config.email,
                      templates: {
                        ...config.email.templates,
                        [activeTplKey]: { ...activeTemplate, heading: e.target.value },
                      },
                    },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "پاورقی ایمیل (Footer Note)" : "Footer Note"}
              </label>
              <textarea
                rows={2}
                value={activeTemplate.footerNote}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    email: {
                      ...config.email,
                      templates: {
                        ...config.email.templates,
                        [activeTplKey]: { ...activeTemplate, footerNote: e.target.value },
                      },
                    },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none resize-none"
              />
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void onSaveConfig()}
                className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-4 py-2 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap"
              >
                {savingConfig ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                <span>{isFa ? "ذخیره قالب ایمیل" : "Save Email Template"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: Email Delivery Logs Table */}
      <div className="rounded-lg border border-rm-border bg-rm-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-rm-border bg-rm-header">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "تاریخچه و گزارش ارسال ایمیل‌ها" : "Outbound Email Delivery Logs"}
            </h3>
            <p className="text-[11px] text-rm-subtle font-mono tabular-nums">
              {filteredLogs.length} / {emailLogs.length} {isFa ? "مورد ثبت‌شده" : "recorded entries"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-rm-subtle absolute top-1/2 -translate-y-1/2 start-2.5 pointer-events-none" />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder={isFa ? "جستجو در ایمیل‌ها..." : "Filter by email, subject..."}
                className="rounded-md border border-rm-border bg-rm-canvas ps-8 pe-3 py-1.5 text-xs text-rm-ink w-48 focus:border-rm-accent focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas p-0.5">
              {(["all", "sent", "failed", "skipped"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setLogStatusFilter(st)}
                  className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                    logStatusFilter === st
                      ? "bg-rm-accent text-rm-accent-contrast"
                      : "text-rm-muted hover:text-rm-ink"
                  }`}
                >
                  {st === "all"
                    ? isFa ? "همه" : "All"
                    : st === "sent"
                      ? isFa ? "موفق" : "Sent"
                      : st === "failed"
                        ? isFa ? "ناموفق" : "Failed"
                        : isFa ? "متوقف" : "Skipped"}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void onRefreshEmails()}
              className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-surface px-2.5 py-1.5 text-xs text-rm-muted hover:text-rm-ink"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              disabled={clearingLogs || emailLogs.length === 0}
              onClick={() => void handleClearLogs()}
              className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-surface px-2.5 py-1.5 text-xs text-rm-crimson-ink hover:border-rm-crimson disabled:opacity-40 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{isFa ? "پاک‌سازی" : "Clear"}</span>
            </button>
          </div>
        </div>

        {filteredLogs.length === 0 ? (
          <div className="p-8 text-center text-xs text-rm-subtle">
            {isFa
              ? "هیچ ایمیلی با فیلتر انتخاب‌شده ثبت نشده است. با ارسال ایمیل تست یا پیام از بخش بالا گزارش اینجا ظاهر می‌شود."
              : "No email delivery logs match your filter yet."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table dir="ltr" className="w-full text-left text-xs font-mono tabular-nums border-collapse">
              <thead>
                <tr className="border-b border-rm-border bg-rm-canvas text-[11px] font-sans text-rm-subtle">
                  <th className="py-2.5 px-4">{isFa ? "زمان (UTC)" : "Time (UTC)"}</th>
                  <th className="py-2.5 px-4">{isFa ? "وضعیت" : "Status"}</th>
                  <th className="py-2.5 px-4">{isFa ? "دسته" : "Category"}</th>
                  <th className="py-2.5 px-4">{isFa ? "گیرنده" : "Recipient"}</th>
                  <th className="py-2.5 px-4">{isFa ? "موضوع و جزئیات" : "Subject & Details"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/70">
                {filteredLogs.slice(0, 50).map((log) => (
                  <tr key={log.id} className="hover:bg-rm-elevated/40">
                    <td className="py-2.5 px-4 text-rm-subtle whitespace-nowrap">
                      {log.timestampUtc.replace("T", " ").slice(0, 19)}
                    </td>
                    <td className="py-2.5 px-4 font-sans font-medium whitespace-nowrap">
                      <span
                        className={
                          log.status === "sent"
                            ? "text-rm-jade"
                            : log.status === "failed"
                              ? "text-rm-crimson"
                              : "text-rm-amber"
                        }
                      >
                        {log.status === "sent"
                          ? isFa ? "ارسال شد" : "Sent"
                          : log.status === "failed"
                            ? isFa ? "خطا" : "Failed"
                            : isFa ? "غیرفعال" : "Skipped"}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-rm-muted whitespace-nowrap">{log.category}</td>
                    <td className="py-2.5 px-4 text-rm-ink whitespace-nowrap">{log.to}</td>
                    <td className="py-2.5 px-4 font-sans text-rm-body max-w-md">
                      <div className="truncate font-medium text-rm-ink">{log.subject}</div>
                      {log.error && (
                        <div className="text-[11px] text-rm-crimson truncate mt-0.5">{log.error}</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

/* ============================================================================
 * 2. NOTIFICATIONS, LIVE ANNOUNCEMENTS & CHANNELS MANAGEMENT
 * ========================================================================== */

interface AdminNotificationsSectionProps {
  lang: "en" | "fa";
  config: SiteAdminConfig;
  onChangeConfig: (next: SiteAdminConfig) => void;
  onSaveConfig: (next?: SiteAdminConfig) => Promise<void>;
  savingConfig: boolean;
  announcements: SiteAnnouncement[];
  telegramConfigured: boolean;
  smtpConfigured: boolean;
  onRefreshNotifications: () => Promise<void>;
  onRuntimeChanged: () => void;
  onNotifyBanner: (type: "ok" | "err", text: string) => void;
}

export const AdminNotificationsSection: React.FC<AdminNotificationsSectionProps> = ({
  lang,
  config,
  onChangeConfig,
  onSaveConfig,
  savingConfig,
  announcements,
  telegramConfigured,
  smtpConfigured,
  onRefreshNotifications,
  onRuntimeChanged,
  onNotifyBanner,
}) => {
  const isFa = lang === "fa";

  // New notification/announcement form
  const [titleFa, setTitleFa] = useState("");
  const [titleEn, setTitleEn] = useState("");
  const [bodyFa, setBodyFa] = useState("");
  const [bodyEn, setBodyEn] = useState("");
  const [severity, setSeverity] = useState<AnnouncementSeverity>("info");
  const [audience, setAudience] = useState<AnnouncementAudience>("all");
  const [pinned, setPinned] = useState(true);
  const [pushToNotificationCenter, setPushToNotificationCenter] = useState(true);
  const [playSound, setPlaySound] = useState(true);
  const [expiresHours, setExpiresHours] = useState("24");
  const [alsoSendEmail, setAlsoSendEmail] = useState(false);
  const [alsoSendTelegram, setAlsoSendTelegram] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const [testingTg, setTestingTg] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setPublishing(true);
    try {
      const exp = Number(expiresHours);
      const res = await createAdminNotification({
        titleFa: titleFa.trim(),
        titleEn: titleEn.trim() || titleFa.trim(),
        bodyFa: bodyFa.trim(),
        bodyEn: bodyEn.trim() || bodyFa.trim(),
        severity,
        audience,
        pinned,
        active: true,
        pushToNotificationCenter,
        playSound,
        expiresHours: Number.isFinite(exp) && exp > 0 ? exp : null,
        alsoSendEmail,
        alsoSendTelegram,
      });
      setTitleFa("");
      setTitleEn("");
      setBodyFa("");
      setBodyEn("");
      await onRefreshNotifications();
      onRuntimeChanged();
      onNotifyBanner(
        "ok",
        isFa
          ? `اطلاعیه و نوتیفیکیشن منتشر شد${res.emailDispatchedCount > 0 ? ` (${res.emailDispatchedCount} ایمیل ارسال شد)` : ""}${res.telegramSent ? " · تلگرام ارسال شد" : ""}.`
          : `Notification published${res.emailDispatchedCount > 0 ? ` (${res.emailDispatchedCount} emails)` : ""}${res.telegramSent ? " · Telegram sent" : ""}.`
      );
    } catch (err) {
      onNotifyBanner("err", err instanceof Error ? err.message : "Failed to publish notification.");
    } finally {
      setPublishing(false);
    }
  };

  const handleToggleAnnouncement = async (item: SiteAnnouncement, field: "active" | "pinned") => {
    setBusyId(item.id);
    try {
      await updateAdminNotification(item.id, { [field]: !item[field] });
      await onRefreshNotifications();
      onRuntimeChanged();
    } catch (err) {
      onNotifyBanner("err", err instanceof Error ? err.message : "Failed to update notification.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    setBusyId(id);
    try {
      await deleteAdminNotification(id);
      await onRefreshNotifications();
      onRuntimeChanged();
      onNotifyBanner("ok", isFa ? "اطلاعیه حذف شد." : "Notification deleted.");
    } catch (err) {
      onNotifyBanner("err", err instanceof Error ? err.message : "Failed to delete notification.");
    } finally {
      setBusyId(null);
    }
  };

  const handleTestTelegram = async () => {
    setTestingTg(true);
    try {
      const res = await testAdminTelegram();
      if (res.ok) {
        onNotifyBanner("ok", isFa ? "پیام تست تلگرام با موفقیت ارسال شد." : "Telegram test alert sent successfully.");
      } else {
        onNotifyBanner("err", res.error || (isFa ? "ارسال پیام تست تلگرام ناموفق بود." : "Telegram test failed."));
      }
    } finally {
      setTestingTg(false);
    }
  };

  const severityIcon = (sev: AnnouncementSeverity) => {
    if (sev === "critical") return <OctagonAlert className="h-4 w-4 text-rm-crimson shrink-0" />;
    if (sev === "warning") return <AlertTriangle className="h-4 w-4 text-rm-amber shrink-0" />;
    if (sev === "success") return <CheckCircle2 className="h-4 w-4 text-rm-jade shrink-0" />;
    return <Info className="h-4 w-4 text-rm-accent shrink-0" />;
  };

  return (
    <div className="space-y-6" data-testid="admin-section-notifications">
      {/* Row 1: Publish Live Site Notification / Announcement + Multi-Channel Blast */}
      <form
        onSubmit={handlePublish}
        className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-rm-border">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa
                ? "ارسال نوتیفیکیشن سراسری و اطلاعیه زنده در کل سایت"
                : "Publish Live Site-Wide Notification & Announcement"}
            </h3>
            <p className="text-xs text-rm-subtle mt-0.5">
              {isFa
                ? "بلافاصله در نوار بالای سایت و مرکز نوتیفیکیشن کاربران نمایش داده می‌شود و می‌تواند هم‌زمان به ایمیل و تلگرام ارسال شود."
                : "Appears immediately in users' workspace banners and Notification Center, with optional Email & Telegram broadcast."}
            </p>
          </div>
          <button
            type="button"
            disabled={testingTg || !telegramConfigured}
            onClick={() => void handleTestTelegram()}
            className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-ink hover:border-rm-accent disabled:opacity-50 whitespace-nowrap"
          >
            {testingTg ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            <span>
              {telegramConfigured
                ? isFa ? "تست بات تلگرام" : "Test Telegram Bot"
                : isFa ? "تلگرام تنظیم‌نشده" : "Telegram Unconfigured"}
            </span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "عنوان فارسی *" : "Persian Title *"}
            </label>
            <input
              type="text"
              required
              value={titleFa}
              onChange={(e) => setTitleFa(e.target.value)}
              placeholder={isFa ? "مثلاً: اضافه شدن استراتژی جدید به آرنا" : "Persian headline..."}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "عنوان انگلیسی (اختیاری)" : "English Title (Optional)"}
            </label>
            <input
              type="text"
              dir="ltr"
              value={titleEn}
              onChange={(e) => setTitleEn(e.target.value)}
              placeholder="New strategy deployed to Arena..."
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "متن پیام فارسی *" : "Persian Message *"}
            </label>
            <textarea
              required
              rows={3}
              value={bodyFa}
              onChange={(e) => setBodyFa(e.target.value)}
              placeholder={isFa ? "توضیحات کامل اطلاعیه یا هشدار..." : "Detailed Persian notification text..."}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "متن پیام انگلیسی (اختیاری)" : "English Message (Optional)"}
            </label>
            <textarea
              rows={3}
              dir="ltr"
              value={bodyEn}
              onChange={(e) => setBodyEn(e.target.value)}
              placeholder="Detailed English notification text..."
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "سطح اهمیت (Severity)" : "Severity"}
            </label>
            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value as AnnouncementSeverity)}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            >
              <option value="info">{isFa ? "اطلاع‌رسانی (Info)" : "Info"}</option>
              <option value="success">{isFa ? "موفقیت / خبر خوب (Success)" : "Success"}</option>
              <option value="warning">{isFa ? "هشدار (Warning)" : "Warning"}</option>
              <option value="critical">{isFa ? "فوری / بحرانی (Critical)" : "Critical"}</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "مخاطبان هدف" : "Target Audience"}
            </label>
            <select
              value={audience}
              onChange={(e) => setAudience(e.target.value as AnnouncementAudience)}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            >
              <option value="all">{isFa ? "همه کاربران (ادمین + اعضا)" : "All Users"}</option>
              <option value="members">{isFa ? "فقط اعضای عادی (Members)" : "Members Only"}</option>
              <option value="admins">{isFa ? "فقط مدیران (Admins)" : "Admins Only"}</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "مدت نمایش (ساعت، ۰ = دائمی)" : "Auto-Expire Hours (0 = Permanent)"}
            </label>
            <input
              type="number"
              min={0}
              max={2160}
              value={expiresHours}
              onChange={(e) => setExpiresHours(e.target.value)}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono tabular-nums text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-rm-body pt-1">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} className="accent-rm-accent" />
            <span>{isFa ? "نمایش به صورت بنر بالای صفحه" : "Pin as Top Banner"}</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={pushToNotificationCenter}
              onChange={(e) => setPushToNotificationCenter(e.target.checked)}
              className="accent-rm-accent"
            />
            <span>{isFa ? "ثبت در مرکز نوتیفیکیشن کاربران" : "Push to Notification Center"}</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={playSound} onChange={(e) => setPlaySound(e.target.checked)} className="accent-rm-accent" />
            <span>{isFa ? "پخش صدای هشدار" : "Play Alert Tone"}</span>
          </label>
          <label className={`inline-flex items-center gap-2 ${smtpConfigured ? "cursor-pointer" : "opacity-50"}`}>
            <input
              type="checkbox"
              disabled={!smtpConfigured}
              checked={alsoSendEmail}
              onChange={(e) => setAlsoSendEmail(e.target.checked)}
              className="accent-rm-accent"
            />
            <span>{isFa ? "ارسال هم‌زمان ایمیل به مخاطبان" : "Also Send Email"}</span>
          </label>
          <label className={`inline-flex items-center gap-2 ${telegramConfigured ? "cursor-pointer" : "opacity-50"}`}>
            <input
              type="checkbox"
              disabled={!telegramConfigured}
              checked={alsoSendTelegram}
              onChange={(e) => setAlsoSendTelegram(e.target.checked)}
              className="accent-rm-accent"
            />
            <span>{isFa ? "ارسال هم‌زمان به تلگرام" : "Also Send Telegram"}</span>
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={publishing}
            className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-4 py-2 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap"
          >
            {publishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bell className="h-3.5 w-3.5" />}
            <span>{isFa ? "انتشار اطلاعیه و نوتیفیکیشن" : "Publish Notification"}</span>
          </button>
        </div>
      </form>

      {/* Row 2: Active & Historical Announcements List */}
      <div className="rounded-lg border border-rm-border bg-rm-surface overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-rm-border bg-rm-header">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "اطلاعیه‌ها و نوتیفیکیشن‌های منتشرشده" : "Published Announcements & Push History"}
            </h3>
            <p className="text-[11px] text-rm-subtle font-mono tabular-nums">
              {announcements.length} {isFa ? "مورد" : "items"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRefreshNotifications()}
            className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-surface px-2.5 py-1.5 text-xs text-rm-muted hover:text-rm-ink"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>

        {announcements.length === 0 ? (
          <div className="p-8 text-center text-xs text-rm-subtle">
            {isFa
              ? "هنوز هیچ اطلاعیه سراسری منتشر نشده است. از فرم بالا اولین اطلاعیه زنده را ارسال کنید."
              : "No announcements published yet. Use the form above to broadcast a live notification."}
          </div>
        ) : (
          <div className="divide-y divide-rm-border">
            {announcements.map((item) => (
              <div key={item.id} className="p-4 flex flex-wrap items-start justify-between gap-4 hover:bg-rm-elevated/30">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {severityIcon(item.severity)}
                    <span className="font-semibold text-rm-ink">
                      {isFa ? item.titleFa : item.titleEn}
                    </span>
                    <span className="text-rm-subtle">·</span>
                    <span className={item.active ? "text-rm-jade font-medium" : "text-rm-subtle"}>
                      {item.active ? (isFa ? "فعال" : "Active") : isFa ? "متوقف" : "Paused"}
                    </span>
                    <span className="text-rm-subtle">·</span>
                    <span className="text-rm-muted">
                      {item.audience === "all"
                        ? isFa ? "همه کاربران" : "All"
                        : item.audience === "admins"
                          ? isFa ? "مدیران" : "Admins"
                          : isFa ? "اعضا" : "Members"}
                    </span>
                    {item.pinned && (
                      <>
                        <span className="text-rm-subtle">·</span>
                        <span className="text-rm-accent">{isFa ? "سنجاق‌شده" : "Pinned"}</span>
                      </>
                    )}
                  </div>
                  <p className="text-xs text-rm-body leading-relaxed">
                    {isFa ? item.bodyFa : item.bodyEn}
                  </p>
                  <div dir="ltr" className="text-[11px] font-mono tabular-nums text-rm-subtle">
                    By {item.createdBy} · {item.createdAtUtc.replace("T", " ").slice(0, 19)} UTC
                    {item.expiresAtUtc ? ` · Expires ${item.expiresAtUtc.replace("T", " ").slice(0, 16)} UTC` : " · Permanent"}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => void handleToggleAnnouncement(item, "pinned")}
                    title={item.pinned ? (isFa ? "برداشتن از بنر" : "Unpin") : isFa ? "سنجاق در بنر" : "Pin"}
                    className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs text-rm-body hover:border-rm-accent disabled:opacity-50"
                  >
                    {item.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => void handleToggleAnnouncement(item, "active")}
                    className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs text-rm-body hover:border-rm-accent disabled:opacity-50 whitespace-nowrap"
                  >
                    <Power className="h-3.5 w-3.5" />
                    <span>{item.active ? (isFa ? "توقف" : "Pause") : isFa ? "فعال" : "Activate"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => void handleDeleteAnnouncement(item.id)}
                    aria-label="Delete announcement"
                    className="inline-flex items-center justify-center rounded-md border border-rm-border bg-rm-canvas p-1.5 text-rm-crimson-ink hover:border-rm-crimson disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Row 3: Global Notification Policy & Alert Channel Settings */}
      <div className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-4">
        <div className="border-b border-rm-border pb-3">
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa ? "سیاست‌های پیش‌فرض نوتیفیکیشن و کانال‌های هشدار کل سایت" : "Global Notification Policies & Alert Channels"}
          </h3>
          <p className="text-xs text-rm-subtle mt-0.5">
            {isFa
              ? "کنترل فیلترها، صدای هشدار، محدودیت ضداسپم و کانال‌های خارجی (ایمیل و تلگرام) برای تمام ربات‌ها و اسکنرها."
              : "Control site-wide alert tier floors, anti-spam cooldowns, audio defaults, and automated bot alert channels."}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "حداقل سطح هشدار پیش‌فرض" : "Default Minimum Alert Tier"}
            </label>
            <select
              value={config.notifications.defaultMinTier}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  notifications: {
                    ...config.notifications,
                    defaultMinTier: e.target.value as "TIER_1_AND_2" | "TIER_1_ONLY",
                  },
                })
              }
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            >
              <option value="TIER_1_AND_2">TIER 1 + TIER 2</option>
              <option value="TIER_1_ONLY">TIER 1 ONLY</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "فیلتر سشن معاملاتی" : "Default Session Filter"}
            </label>
            <select
              value={config.notifications.defaultSessionFilter}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  notifications: {
                    ...config.notifications,
                    defaultSessionFilter: e.target.value as "ALL_HOURS" | "LONDON_NY_ONLY",
                  },
                })
              }
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            >
              <option value="ALL_HOURS">{isFa ? "۲۴ ساعته (همه سشن‌ها)" : "24/7 All Hours"}</option>
              <option value="LONDON_NY_ONLY">{isFa ? "فقط سشن لندن / نیویورک" : "London / NY Only"}</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "فاصله ضداسپم (دقیقه)" : "Anti-Spam Cooldown (Minutes)"}
            </label>
            <input
              type="number"
              min={1}
              max={240}
              value={config.notifications.defaultCooldownMinutes}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  notifications: {
                    ...config.notifications,
                    defaultCooldownMinutes: Number(e.target.value) || 30,
                  },
                })
              }
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono tabular-nums text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "حداقل اطمینان هشدار FVG (%)" : "FVG Alert Min Confidence (%)"}
            </label>
            <input
              type="number"
              min={50}
              max={95}
              value={config.notifications.fvgMinConfidencePct}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  notifications: {
                    ...config.notifications,
                    fvgMinConfidencePct: Number(e.target.value) || 75,
                  },
                })
              }
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono tabular-nums text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
          {(
            [
              ["globalInAppEnabled", "نوتیفیکیشن داخل برنامه فعال", "Global In-App Notifications"],
              ["defaultSoundEnabled", "صدای هشدار به‌صورت پیش‌فرض فعال", "Default Audio Chimes"],
              ["defaultBearishReversalOverride", "اولویت فوری هشدار ریزش طلا", "Bearish Reversal Override"],
              ["emailAlertsEnabled", "ارسال هشدارهای خودکار ایمیلی", "Automated Email Alerts"],
              ["telegramAlertsEnabled", "ارسال هشدارهای خودکار تلگرام", "Automated Telegram Alerts"],
              ["arenaMilestoneAlerts", "هشدار رویدادهای مهم آرنا", "Arena Milestone Alerts"],
            ] as const
          ).map(([field, faLabel, enLabel]) => (
            <label
              key={field}
              className="flex items-center justify-between gap-2 rounded-md border border-rm-border bg-rm-canvas px-3 py-2 cursor-pointer"
            >
              <span className="text-rm-body">{isFa ? faLabel : enLabel}</span>
              <input
                type="checkbox"
                checked={config.notifications[field]}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    notifications: {
                      ...config.notifications,
                      [field]: e.target.checked,
                    },
                  })
                }
                className="accent-rm-accent"
              />
            </label>
          ))}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={savingConfig}
            onClick={() => void onSaveConfig()}
            className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-4 py-2 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap"
          >
            {savingConfig ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            <span>{isFa ? "ذخیره سیاست‌های نوتیفیکیشن" : "Save Notification Policies"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
