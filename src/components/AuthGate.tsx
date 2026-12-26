import React, { useEffect, useState } from "react";
import {
  Shield,
  Lock,
  User,
  KeyRound,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Languages,
  Mail,
  ArrowRight,
  Clock,
  RefreshCw,
} from "lucide-react";
import {
  bootstrapMasterAdmin,
  fetchLoginStatus,
  loginWithCredentials,
  verifyLoginOtp,
  approveWithSecondPassword,
  type AuthSessionState,
} from "../lib/authApi";
import type { CustomThemePalette, ThemeId } from "../lib/theme";
import { RadarBrandMark } from "./RadarBrandMark";
import { ThemeSwitcherMenu } from "./ThemeSwitcherMenu";

interface AuthGateProps {
  session: AuthSessionState | null;
  loading: boolean;
  lang: "en" | "fa";
  onToggleLang: () => void;
  onRefreshSession: () => Promise<void>;
  themeId: ThemeId;
  customPalette: CustomThemePalette;
  onSelectTheme: (id: ThemeId) => void;
  pendingAdminRedirect?: boolean;
}

function formatCountdown(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  session,
  loading,
  lang,
  onToggleLang,
  onRefreshSession,
  themeId,
  customPalette,
  onSelectTheme,
  pendingAdminRedirect = false,
}) => {
  const isFa = lang === "fa";

  // Form states
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [otpCode, setOtpCode] = useState("");

  // Flow states
  const [stage, setStage] = useState<"credentials" | "pending_approval" | "enter_otp">("credentials");
  const [currentRequestId, setCurrentRequestId] = useState<string | null>(null);
  const [maskedEmail, setMaskedEmail] = useState<string>("");
  const [isAdminLogin, setIsAdminLogin] = useState(false);
  const [adminSecondPassInput, setAdminSecondPassInput] = useState("");
  const [submittingSecondPass, setSubmittingSecondPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remainingAttempts, setRemainingAttempts] = useState<number | null>(null);
  const [lockoutSec, setLockoutSec] = useState(0);

  // Sync lockout from session
  useEffect(() => {
    if (session?.lockoutRetryAfterSec && session.lockoutRetryAfterSec > 0) {
      setLockoutSec(session.lockoutRetryAfterSec);
    }
  }, [session?.lockoutRetryAfterSec]);

  // Lockout countdown timer
  useEffect(() => {
    if (lockoutSec <= 0) return;
    const id = window.setInterval(() => {
      setLockoutSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [lockoutSec]);

  // Polling for Admin approval when in pending_approval stage
  useEffect(() => {
    if (stage !== "pending_approval" || !currentRequestId) return;
    let cancelled = false;

    const checkStatus = async () => {
      try {
        const res = await fetchLoginStatus(currentRequestId);
        if (cancelled) return;
        if (res.rejected) {
          setError(
            isFa
              ? "درخواست ورود توسط مدیر سامانه رد شد."
              : "Login request was rejected by the administrator."
          );
          setStage("credentials");
          setCurrentRequestId(null);
        } else if (res.approved) {
          setStage("enter_otp");
          setError(null);
        }
      } catch {
        // ignore polling errors
      }
    };

    const intervalId = window.setInterval(() => {
      void checkStatus();
    }, 2500);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [stage, currentRequestId, isFa]);

  // First-run Master Admin bootstrap
  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim() || username.trim().length < 3) {
      setError(isFa ? "نام کاربری باید حداقل ۳ کاراکتر باشد." : "Username must be at least 3 characters.");
      return;
    }
    if (password.length < 8) {
      setError(isFa ? "رمز عبور باید حداقل ۸ کاراکتر باشد." : "Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError(isFa ? "رمزهای عبور مطابقت ندارند." : "Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await bootstrapMasterAdmin(username.trim(), password, confirmPassword);
      if (!res.ok) {
        setError(res.error || (isFa ? "ثبت مدیر با خطا مواجه شد." : "Setup failed."));
        return;
      }
      await onRefreshSession();
    } finally {
      setSubmitting(false);
    }
  };

  // Stage 1: Submit Username & Password
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockoutSec > 0) return;
    setError(null);

    if (!username.trim() || !password.trim()) {
      setError(isFa ? "لطفاً نام کاربری و رمز عبور را وارد کنید." : "Please enter your username and password.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await loginWithCredentials(username.trim(), password);
      if (!res.ok) {
        if (res.retryAfterSec && res.retryAfterSec > 0) {
          setLockoutSec(res.retryAfterSec);
          setRemainingAttempts(0);
        } else if (typeof res.remainingAttempts === "number") {
          setRemainingAttempts(res.remainingAttempts);
        }
        setError(
          res.code === "LOCKED_OUT"
            ? isFa
              ? "تعداد تلاش‌های ناموفق بیش از حد بود. دسترسی موقتاً قفل شد."
              : "Too many failed attempts. Access is temporarily locked."
            : res.code === "SMTP_UNCONFIGURED"
              ? isFa
                ? "سرور ارسال ایمیل (SMTP) هنوز توسط مدیر تنظیم نشده است."
                : "SMTP server is not configured yet. Contact your administrator."
              : res.error || (isFa ? "نام کاربری یا رمز عبور نامعتبر است." : "Invalid username or password.")
        );
        return;
      }

      // If directly authenticated (e.g. Master Admin)
      if (res.stage === "authenticated") {
        await onRefreshSession();
        return;
      }

      // If member or admin requiring Stage 2 Admin approval
      if (res.stage === "approval_pending" && res.requestId) {
        setCurrentRequestId(res.requestId);
        setMaskedEmail(res.emailMasked || "");
        setIsAdminLogin(Boolean(res.isAdminLogin));
        setAdminSecondPassInput("");
        setStage("pending_approval");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSecondPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentRequestId || !adminSecondPassInput.trim()) return;
    setError(null);
    setSubmittingSecondPass(true);
    try {
      const res = await approveWithSecondPassword(currentRequestId, adminSecondPassInput.trim());
      if (res.ok) {
        setStage("enter_otp");
        setAdminSecondPassInput("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : isFa ? "رمز دوم نادرست است." : "Invalid second password.");
    } finally {
      setSubmittingSecondPass(false);
    }
  };

  // Stage 2: Submit 6-digit OTP Code
  const handleOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentRequestId) return;
    setError(null);

    const cleanCode = otpCode.replace(/\D/g, "");
    if (cleanCode.length !== 6) {
      setError(isFa ? "کد تایید باید ۶ رقم باشد." : "Access code must be 6 digits.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await verifyLoginOtp(currentRequestId, cleanCode);
      if (!res.ok) {
        if (typeof res.remainingAttempts === "number") {
          setRemainingAttempts(res.remainingAttempts);
        }
        setError(res.error || (isFa ? "کد تایید نامعتبر است." : "Invalid access code."));
        return;
      }
      await onRefreshSession();
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = () => {
    setStage("credentials");
    setCurrentRequestId(null);
    setOtpCode("");
    setIsAdminLogin(false);
    setAdminSecondPassInput("");
    setError(null);
  };

  const needsMasterSetup = Boolean(session?.needsMasterSetup);
  const smtpConfigured = Boolean(session?.smtpStatus?.configured);

  return (
    <div
      dir={isFa ? "rtl" : "ltr"}
      data-testid="auth-gate-screen"
      className="min-h-screen w-full bg-rm-canvas text-rm-ink flex flex-col items-center justify-center p-4 sm:p-6"
    >
      {/* Top Language & Theme Controls */}
      <div className="fixed top-4 end-4 z-20 flex items-center gap-2">
        <ThemeSwitcherMenu
          themeId={themeId}
          customPalette={customPalette}
          onSelectTheme={onSelectTheme}
          lang={lang}
          placement="bottom"
          testIdPrefix="auth-theme-menu"
        />
        <button
          type="button"
          onClick={onToggleLang}
          data-testid="auth-lang-toggle"
          className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-surface px-3 py-1.5 text-xs font-medium text-rm-ink hover:border-rm-accent/60 transition-colors"
        >
          <Languages className="h-3.5 w-3.5 text-rm-accent" />
          <span>{isFa ? "English" : "فارسی"}</span>
        </button>
      </div>

      {/* Main Single-Elevation Access Vault Card */}
      <div className="w-full max-w-md rounded-xl border border-rm-border bg-rm-surface shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="border-b border-rm-border px-6 py-6 text-center space-y-3">
          <div className="flex justify-center">
            {stage === "enter_otp" ? (
              <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-rm-jade/45 bg-rm-jade/12 text-rm-jade">
                <Mail className="h-5 w-5" />
              </div>
            ) : stage === "pending_approval" ? (
              <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-rm-accent/45 bg-rm-accent/12 text-rm-accent">
                <Clock className="h-5 w-5" />
              </div>
            ) : (
              <RadarBrandMark lang={lang} size="lg" showSubtitle={false} centered />
            )}
          </div>
          <div>
            <h1 className="text-base font-semibold text-rm-body">
              {stage === "enter_otp"
                ? isFa
                  ? "تایید کد دسترسی"
                  : "Verify Access Code"
                : stage === "pending_approval"
                  ? isFa
                    ? "تایید مرحله دوم ورود"
                    : "Second-Step Approval"
                  : needsMasterSetup
                    ? isFa
                      ? "راه‌اندازی حساب مدیر سامانه"
                      : "Initial Master Admin Setup"
                    : isFa
                      ? "ورود امن به پنل کاربری"
                      : "Secure Workspace Access"}
            </h1>
            <p className="mt-1 text-xs text-rm-muted leading-relaxed">
              {isFa
                ? "احراز هویت دومرحله‌ای با رمز عبور و تایید ایمیلی مدیر سامانه."
                : "Two-step authentication with credentials and admin-approved email OTP."}
            </p>
            {pendingAdminRedirect && !loading && !needsMasterSetup && (
              <div className="mt-2.5 rounded-md border border-rm-jade/40 bg-rm-jade/10 px-3 py-2 text-[11px] text-rm-jade-ink leading-relaxed">
                {isFa
                  ? "لینک تایید ورود دریافت شد. پس از ورود با حساب مدیر، بخش «مدیریت کاربران و تایید ورود» به صورت خودکار باز می‌شود."
                  : "Approval link detected. Sign in as Administrator and the Users & Logins approval panel will open automatically."}
              </div>
            )}
          </div>

          {/* Two-Step Progress Indicator */}
          {!loading && !needsMasterSetup && (
            <div className="pt-1 flex items-center justify-center gap-3 text-[11px] font-medium">
              <span
                className={`inline-flex items-center gap-1.5 ${
                  stage === "credentials" ? "text-rm-accent font-semibold" : "text-rm-jade"
                }`}
              >
                {stage !== "credentials" ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <span className="flex h-4 w-4 items-center justify-center rounded-full border border-rm-accent/70 font-mono text-[10px]">
                    1
                  </span>
                )}
                <span>{isFa ? "نام کاربری و رمز" : "Credentials"}</span>
              </span>

              <ArrowRight className={`h-3 w-3 text-rm-subtle ${isFa ? "rotate-180" : ""}`} />

              <span
                className={`inline-flex items-center gap-1.5 ${
                  stage === "pending_approval"
                    ? "text-rm-accent font-semibold"
                    : stage === "enter_otp"
                      ? "text-rm-jade font-semibold"
                      : "text-rm-subtle"
                }`}
              >
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded-full border font-mono text-[10px] ${
                    stage !== "credentials" ? "border-rm-accent/70" : "border-rm-border"
                  }`}
                >
                  2
                </span>
                <span>
                  {stage === "enter_otp"
                    ? isFa
                      ? "کد ایمیل (OTP)"
                      : "Email OTP"
                    : isFa
                      ? "تایید مدیر و ایمیل"
                      : "Admin Approval"}
                </span>
              </span>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          {loading ? (
            <div className="py-8 flex flex-col items-center justify-center gap-3 text-xs text-rm-muted">
              <Loader2 className="h-5 w-5 animate-spin text-rm-accent" />
              <span>{isFa ? "در حال بررسی نشست امن..." : "Verifying secure session..."}</span>
            </div>
          ) : needsMasterSetup ? (
            /* First-Run Master Admin Setup Form */
            <form onSubmit={handleBootstrap} className="space-y-4" data-testid="master-admin-setup-form">
              <div className="rounded-lg border border-rm-accent/35 bg-rm-accent/10 p-3 text-xs text-rm-ink leading-relaxed flex gap-2.5">
                <KeyRound className="h-4 w-4 text-rm-accent shrink-0 mt-0.5" />
                <span>
                  {isFa
                    ? "مشخصات مدیر اصلی (APP_ADMIN_PASS) هنوز تنظیم نشده است. یک‌بار نام کاربری و رمز عبور مدیر را تعیین فرمایید."
                    : "Master Admin is not configured yet. Create the initial administrator username and password."}
                </span>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-rm-body">
                  {isFa ? "نام کاربری مدیر اصلی" : "Admin Username"}
                </label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  required
                  className="w-full rounded-lg border border-rm-border bg-rm-input px-3.5 py-2.5 text-sm text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-rm-body">
                  {isFa ? "رمز عبور مدیر اصلی (حداقل ۸ کاراکتر)" : "Admin Password (min 8 chars)"}
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    className="w-full rounded-lg border border-rm-border bg-rm-input ps-3.5 pe-10 py-2.5 text-sm text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label="Toggle password visibility"
                    className="absolute inset-y-0 end-2.5 flex items-center text-rm-muted hover:text-rm-ink"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-rm-body">
                  {isFa ? "تکرار رمز عبور مدیر" : "Confirm Password"}
                </label>
                <input
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  className="w-full rounded-lg border border-rm-border bg-rm-input px-3.5 py-2.5 text-sm text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
                />
              </div>

              {error && (
                <div role="alert" className="rounded-lg border border-rm-crimson/45 bg-rm-crimson/12 px-3 py-2 text-xs text-rm-crimson-ink flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-rm-crimson" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-rm-accent py-2.5 text-sm font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-60 transition-colors inline-flex items-center justify-center gap-2"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{isFa ? "ثبت حساب مدیر و ورود" : "Create Master Admin & Enter"}</span>
              </button>
            </form>
          ) : stage === "credentials" ? (
            /* Stage 1: Username & Password Form */
            <form onSubmit={handleLoginSubmit} className="space-y-4" data-testid="login-form">
              {!smtpConfigured && (
                <div
                  role="alert"
                  className="rounded-lg border border-rm-amber/40 bg-rm-amber/10 p-3 text-[11.5px] text-rm-body leading-relaxed space-y-1"
                >
                  <p className="font-semibold text-rm-amber-ink">
                    {isFa ? "توجه: سرور ایمیل (SMTP) هنوز تنظیم نشده است" : "Notice: SMTP Email Server Not Configured"}
                  </p>
                  <p>
                    {isFa
                      ? "مدیر اصلی می‌تواند با رمز ورود وارد شود، اما ورود سایر کاربران مستلزم تنظیم متغیرهای SMTP_HOST و SMTP_PASS در بخش Settings > Secrets است."
                      : "Master admin can sign in with credentials, but member accounts require SMTP_HOST and SMTP_PASS configured in Settings > Secrets."}
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="login-username" className="block text-xs font-medium text-rm-body">
                  {isFa ? "نام کاربری" : "Username"}
                </label>
                <div className="relative">
                  <input
                    id="login-username"
                    data-testid="login-username-input"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={lockoutSec > 0 || submitting}
                    autoComplete="username"
                    placeholder={isFa ? "نام کاربری خود را وارد کنید" : "Enter your username"}
                    required
                    className="w-full rounded-lg border border-rm-border bg-rm-input ps-10 pe-3.5 py-2.5 text-sm text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none disabled:opacity-50"
                  />
                  <User className="absolute inset-y-0 start-3 my-auto h-4 w-4 text-rm-subtle" />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="login-password" className="block text-xs font-medium text-rm-body">
                  {isFa ? "رمز عبور" : "Password"}
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    data-testid="login-password-input"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={lockoutSec > 0 || submitting}
                    autoComplete="current-password"
                    placeholder={isFa ? "رمز عبور خود را وارد کنید" : "Enter your password"}
                    required
                    className="w-full rounded-lg border border-rm-border bg-rm-input ps-3.5 pe-10 py-2.5 text-sm text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label="Toggle password visibility"
                    className="absolute inset-y-0 end-2.5 flex items-center text-rm-muted hover:text-rm-ink"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {lockoutSec > 0 && (
                <div
                  role="alert"
                  className="rounded-lg border border-rm-crimson/45 bg-rm-crimson/15 px-3.5 py-2.5 text-xs text-rm-crimson-ink flex items-center justify-between"
                >
                  <span>{isFa ? "موقتاً قفل شد — تلاش مجدد در:" : "Temporarily locked — try again in:"}</span>
                  <span dir="ltr" className="font-mono tabular-nums font-semibold text-rm-ink">
                    {formatCountdown(lockoutSec)}
                  </span>
                </div>
              )}

              {error && lockoutSec <= 0 && (
                <div
                  role="alert"
                  className="rounded-lg border border-rm-crimson/45 bg-rm-crimson/12 px-3 py-2 text-xs text-rm-crimson-ink flex items-start gap-2"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 text-rm-crimson mt-0.5" />
                  <span>
                    {error}
                    {remainingAttempts !== null && remainingAttempts > 0 && (
                      <span className="block mt-0.5 text-rm-crimson-ink font-mono tabular-nums">
                        {isFa ? `تلاش‌های مجاز باقی‌مانده: ${remainingAttempts}` : `Attempts remaining: ${remainingAttempts}`}
                      </span>
                    )}
                  </span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || lockoutSec > 0}
                data-testid="login-submit-btn"
                className="w-full rounded-lg bg-rm-accent py-2.5 text-sm font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{isFa ? "ورود به حساب" : "Sign In"}</span>
              </button>
            </form>
          ) : stage === "pending_approval" ? (
            /* Stage 2A: Waiting for Admin Approval */
            <div className="space-y-4 py-2 text-center" data-testid="pending-approval-view">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-rm-accent/10 border border-rm-accent/35">
                <Clock className="h-7 w-7 text-rm-accent" />
              </div>

              <div className="space-y-1.5">
                <h3 className="text-sm font-semibold text-rm-ink">
                  {isAdminLogin
                    ? isFa
                      ? "تایید ورود مدیر با رمز دوم"
                      : "Admin Approval via Second Password"
                    : isFa
                      ? "در انتظار تایید مدیر سامانه"
                      : "Awaiting Administrator Approval"}
                </h3>
                <p className="text-xs text-rm-body leading-relaxed">
                  {isFa
                    ? "رمز اول ورود تایید شد. اعلان تایید به ایمیل مدیر ارسال گردید؛ کد ۶ رقمی دسترسی پس از تایید با رمز دوم به ایمیل زیر ارسال می‌شود:"
                    : "Primary password verified. Approval notice sent to admin; a 6-digit access code will be emailed upon second password approval to:"}
                </p>
                <div dir="ltr" className="font-mono text-xs font-semibold text-rm-accent pt-1">
                  {maskedEmail}
                </div>
              </div>

              {/* Direct Second Password Entry Form for Admin */}
              <form
                onSubmit={handleSecondPasswordSubmit}
                className="rounded-lg border border-rm-accent/35 bg-rm-input p-3 text-start space-y-2 mt-2"
              >
                <label className="block text-xs font-semibold text-rm-accent">
                  {isFa ? "ورود با رمز دوم مدیر (متفاوت از رمز اول):" : "Enter Admin Second Password (different from 1st):"}
                </label>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={adminSecondPassInput}
                    onChange={(e) => setAdminSecondPassInput(e.target.value)}
                    placeholder={isFa ? "رمز دوم مدیر..." : "Admin Second Password..."}
                    required
                    className="flex-1 rounded border border-rm-border bg-rm-surface px-3 py-1.5 text-xs text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={submittingSecondPass || !adminSecondPassInput.trim()}
                    className="inline-flex items-center gap-1 rounded bg-rm-accent hover:bg-rm-accent-hover px-3 py-1.5 text-xs font-semibold text-rm-accent-contrast disabled:opacity-50"
                  >
                    {submittingSecondPass && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>{isFa ? "ارسال کد OTP" : "Send OTP"}</span>
                  </button>
                </div>
                <p className="text-[10.5px] text-rm-muted">
                  {isFa
                    ? "می‌توانید رمز دوم را همین‌جا وارد کرده یا روی لینک ارسال‌شده در ایمیل کلیک نمایید."
                    : "You can enter the second password here or click the link sent to your email."}
                </p>
              </form>

              <div className="rounded-lg border border-rm-border bg-rm-input p-2.5 text-[11px] text-rm-muted flex items-center justify-center gap-2">
                <Loader2 className="h-3 w-3 animate-spin text-rm-accent" />
                <span>{isFa ? "بررسی خودکار وضعیت تایید ایمیلی هر چند ثانیه..." : "Checking approval status in real-time..."}</span>
              </div>

              {error && (
                <div role="alert" className="rounded-lg border border-rm-crimson/45 bg-rm-crimson/12 px-3 py-2 text-xs text-rm-crimson-ink">
                  {error}
                </div>
              )}

              <button
                type="button"
                onClick={handleReset}
                className="text-xs text-rm-muted hover:text-rm-ink underline underline-offset-4"
              >
                {isFa ? "انصراف و بازگشت به صفحه ورود" : "Cancel & Return to Login"}
              </button>
            </div>
          ) : (
            /* Stage 2B: Enter 6-digit Email OTP */
            <form onSubmit={handleOtpSubmit} className="space-y-4" data-testid="otp-form">
              <div className="rounded-lg border border-rm-jade/45 bg-rm-jade/12 p-3 text-xs text-rm-jade-ink leading-relaxed flex items-center gap-2.5">
                <CheckCircle2 className="h-5 w-5 text-rm-jade shrink-0" />
                <div>
                  <p className="font-semibold">{isFa ? "درخواست شما تایید شد!" : "Request Approved!"}</p>
                  <p className="text-[11px] opacity-90">
                    {isFa
                      ? `کد ۶ رقمی دسترسی به ایمیل ${maskedEmail} ارسال شد.`
                      : `A 6-digit access code was sent to ${maskedEmail}.`}
                  </p>
                </div>
              </div>

              <div className="space-y-1.5 text-center">
                <label htmlFor="otp-input" className="block text-xs font-medium text-rm-body">
                  {isFa ? "کد ۶ رقمی ارسال‌شده به ایمیل" : "Enter 6-Digit Email Code"}
                </label>
                <input
                  id="otp-input"
                  data-testid="otp-code-input"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="••••••"
                  required
                  autoFocus
                  className="w-full text-center tracking-[0.4em] font-mono text-2xl font-bold rounded-lg border border-rm-border bg-rm-input px-3.5 py-3 text-rm-jade placeholder:text-rm-subtle focus:border-rm-jade focus:outline-none"
                />
              </div>

              {error && (
                <div role="alert" className="rounded-lg border border-rm-crimson/45 bg-rm-crimson/12 px-3 py-2 text-xs text-rm-crimson-ink flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-rm-crimson" />
                  <span>
                    {error}
                    {remainingAttempts !== null && (
                      <span className="block mt-0.5 text-rm-crimson-ink font-mono">
                        {isFa ? `تلاش‌های مجاز باقی‌مانده: ${remainingAttempts}` : `Attempts left: ${remainingAttempts}`}
                      </span>
                    )}
                  </span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || otpCode.length !== 6}
                data-testid="otp-submit-btn"
                className="w-full rounded-lg bg-rm-accent py-2.5 text-sm font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{isFa ? "تایید کد و ورود نهایی" : "Verify & Unlock Workspace"}</span>
              </button>

              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={handleReset}
                  className="text-xs text-rm-muted hover:text-rm-ink underline underline-offset-4"
                >
                  {isFa ? "بازگشت به مرحله ورود" : "Back to Credentials"}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Footer Security Badge */}
        <div className="border-t border-rm-border bg-rm-sidebar px-6 py-3 flex items-center justify-between text-[11px] text-rm-subtle">
          <span>{isFa ? "نشست امن HttpOnly" : "HttpOnly encrypted session"}</span>
          <span className={session?.storageBackend === "firestore" ? "font-mono" : ""}>
            {session?.storageBackend === "firestore"
              ? "Firestore"
              : isFa
                ? "ذخیره‌ساز سرور"
                : "Server Vault"}
          </span>
        </div>
      </div>
    </div>
  );
};
