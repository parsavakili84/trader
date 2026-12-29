import React, { useEffect, useState } from "react";
import {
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
  RefreshCw,
} from "lucide-react";
import {
  bootstrapMasterAdmin,
  loginWithCredentials,
  resendLoginOtp,
  verifyLoginOtp,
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
}) => {
  const isFa = lang === "fa";

  // Form states
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [otpCode, setOtpCode] = useState("");

  // Two-step direct email OTP flow (no second password, no admin approval)
  const [stage, setStage] = useState<"credentials" | "enter_otp">("credentials");
  const [currentRequestId, setCurrentRequestId] = useState<string | null>(null);
  const [maskedEmail, setMaskedEmail] = useState<string>("");
  const [otpExpiresAtMs, setOtpExpiresAtMs] = useState<number | null>(null);
  const [otpRemainingSec, setOtpRemainingSec] = useState<number>(0);
  const [resendCooldownSec, setResendCooldownSec] = useState<number>(0);
  const [resending, setResending] = useState(false);
  const [resendNotice, setResendNotice] = useState<string | null>(null);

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

  // Resend cooldown timer
  useEffect(() => {
    if (resendCooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setResendCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [resendCooldownSec]);

  // OTP expiration timer
  useEffect(() => {
    if (stage !== "enter_otp" || !otpExpiresAtMs) {
      setOtpRemainingSec(0);
      return;
    }
    const update = () => {
      const diff = Math.max(0, Math.ceil((otpExpiresAtMs - Date.now()) / 1000));
      setOtpRemainingSec(diff);
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [stage, otpExpiresAtMs]);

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

  // Step 1: Submit Username & Password -> Directly sends 6-digit email code to user
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockoutSec > 0) return;
    setError(null);
    setResendNotice(null);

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
                : "Email server (SMTP) is not configured yet. Contact your administrator."
              : res.code === "OTP_EMAIL_FAILED"
                ? isFa
                  ? `ارسال کد تایید به ایمیل با خطا مواجه شد: ${res.error || ""}`
                  : res.error || "Could not send verification email."
                : res.error || (isFa ? "نام کاربری یا رمز عبور نامعتبر است." : "Invalid username or password.")
        );
        return;
      }

      // Admin signs in directly with primary password
      if (res.stage === "authenticated") {
        await onRefreshSession();
        return;
      }

      // Member: 6-digit verification code was emailed directly to user
      if (res.stage === "otp_required" && res.requestId) {
        setCurrentRequestId(res.requestId);
        setMaskedEmail(res.emailMasked || "");
        setOtpExpiresAtMs(res.otpExpiresAtMs ?? Date.now() + 10 * 60 * 1000);
        setResendCooldownSec(res.resendCooldownSec ?? 45);
        setRemainingAttempts(null);
        setOtpCode("");
        setStage("enter_otp");
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Step 2: Submit 6-digit Email OTP Code
  const handleOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentRequestId) return;
    setError(null);
    setResendNotice(null);

    const cleanCode = otpCode.replace(/\D/g, "");
    if (cleanCode.length !== 6) {
      setError(isFa ? "کد تایید باید ۶ رقم باشد." : "Verification code must be 6 digits.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await verifyLoginOtp(currentRequestId, cleanCode);
      if (!res.ok) {
        if (typeof res.remainingAttempts === "number") {
          setRemainingAttempts(res.remainingAttempts);
        }
        setError(
          res.code === "OTP_EXPIRED"
            ? isFa
              ? "مهلت کد تایید به پایان رسیده است. لطفاً درخواست ارسال مجدد کد بدهید."
              : "Verification code expired. Please request a new code."
            : res.error || (isFa ? "کد تایید نامعتبر است." : "Invalid verification code.")
        );
        return;
      }
      await onRefreshSession();
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    if (!currentRequestId || resending || resendCooldownSec > 0) return;
    setError(null);
    setResendNotice(null);
    setResending(true);
    try {
      const res = await resendLoginOtp(currentRequestId);
      if (!res.ok) {
        if (res.code === "RESEND_COOLDOWN" && res.retryAfterSec) {
          setResendCooldownSec(res.retryAfterSec);
        }
        if (res.code === "SESSION_EXPIRED") {
          handleReset();
          setError(
            isFa
              ? "نشست ورود منقضی شد. لطفاً مجدداً نام کاربری و رمز عبور را وارد کنید."
              : "Verification session expired. Please sign in again."
          );
          return;
        }
        setError(res.error || (isFa ? "ارسال مجدد کد با خطا مواجه شد." : "Could not resend code."));
        return;
      }
      if (res.otpExpiresAtMs) setOtpExpiresAtMs(res.otpExpiresAtMs);
      setResendCooldownSec(res.resendCooldownSec ?? 45);
      setOtpCode("");
      setResendNotice(
        isFa
          ? `کد ۶ رقمی جدید به ایمیل ${res.emailMasked || maskedEmail} ارسال شد.`
          : `A new 6-digit code was emailed to ${res.emailMasked || maskedEmail}.`
      );
    } finally {
      setResending(false);
    }
  };

  const handleReset = () => {
    setStage("credentials");
    setCurrentRequestId(null);
    setOtpCode("");
    setOtpExpiresAtMs(null);
    setResendCooldownSec(0);
    setResendNotice(null);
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

      {/* Main Single-Elevation Access Card */}
      <div className="w-full max-w-md rounded-xl border border-rm-border bg-rm-surface shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="border-b border-rm-border px-6 py-6 text-center space-y-3">
          <div className="flex justify-center">
            {stage === "enter_otp" ? (
              <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-rm-jade/45 bg-rm-jade/12 text-rm-jade">
                <Mail className="h-5 w-5" />
              </div>
            ) : (
              <RadarBrandMark lang={lang} size="lg" showSubtitle={false} centered />
            )}
          </div>
          <div>
            <h1 className="text-base font-semibold text-rm-body">
              {stage === "enter_otp"
                ? isFa
                  ? "تایید کد ارسال‌شده به ایمیل"
                  : "Verify Email Code"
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
                ? "ورود امن با نام کاربری، رمز عبور و کد تایید یکبارمصرف ارسال‌شده به ایمیل شما."
                : "Sign in with your password and a 6-digit verification code sent directly to your email."}
            </p>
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
                  stage === "enter_otp" ? "text-rm-jade font-semibold" : "text-rm-subtle"
                }`}
              >
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded-full border font-mono text-[10px] ${
                    stage === "enter_otp" ? "border-rm-jade/70" : "border-rm-border"
                  }`}
                >
                  2
                </span>
                <span>{isFa ? "کد تایید ایمیل" : "Email Code"}</span>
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
            /* Step 1: Username & Password Form */
            <form onSubmit={handleLoginSubmit} className="space-y-4" data-testid="login-form">
              {!smtpConfigured && (
                <div
                  role="alert"
                  className="rounded-lg border border-rm-amber/40 bg-rm-amber/10 p-3 text-[11.5px] text-rm-body leading-relaxed space-y-1"
                >
                  <p className="font-semibold text-rm-amber-ink">
                    {isFa ? "توجه: سرور ایمیل (SMTP) هنوز تنظیم نشده است" : "Notice: Email Server Not Configured"}
                  </p>
                  <p>
                    {isFa
                      ? "مدیر اصلی می‌تواند با رمز عبور وارد شود، اما ارسال کد تایید ایمیلی برای کاربران عادی نیازمند تنظیم ایمیل سرور (SMTP یا Webhook) است."
                      : "Master admin can sign in directly, while member email OTP codes require SMTP or email webhook secrets configured."}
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
          ) : (
            /* Step 2: Enter 6-digit Email OTP Code sent directly to user */
            <form onSubmit={handleOtpSubmit} className="space-y-4" data-testid="otp-form">
              <div className="rounded-lg border border-rm-jade/45 bg-rm-jade/12 p-3 text-xs text-rm-jade-ink leading-relaxed flex items-start gap-2.5">
                <Mail className="h-4 w-4 text-rm-jade shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-semibold">
                    {isFa ? "کد تایید به ایمیل شما ارسال شد" : "Verification Code Sent"}
                  </p>
                  <p className="text-[11px] opacity-90">
                    {isFa ? (
                      <>
                        کد ۶ رقمی یکبارمصرف مستقیماً به ایمیل{" "}
                        <span dir="ltr" className="font-mono font-semibold">
                          {maskedEmail}
                        </span>{" "}
                        ارسال گردید.
                      </>
                    ) : (
                      <>
                        A 6-digit verification code was sent directly to{" "}
                        <span dir="ltr" className="font-mono font-semibold">
                          {maskedEmail}
                        </span>
                        .
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="space-y-1.5 text-center">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="otp-input" className="font-medium text-rm-body">
                    {isFa ? "کد ۶ رقمی ایمیل" : "6-Digit Email Code"}
                  </label>
                  {otpRemainingSec > 0 ? (
                    <span dir="ltr" className="font-mono text-[11px] tabular-nums text-rm-muted">
                      {isFa ? `اعتبار: ${formatCountdown(otpRemainingSec)}` : `Expires in ${formatCountdown(otpRemainingSec)}`}
                    </span>
                  ) : (
                    <span className="text-[11px] text-rm-crimson-ink">
                      {isFa ? "کد منقضی شد" : "Code expired"}
                    </span>
                  )}
                </div>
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

              {resendNotice && (
                <div
                  role="status"
                  className="rounded-lg border border-rm-jade/40 bg-rm-jade/10 px-3 py-2 text-xs text-rm-jade-ink flex items-center gap-2"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-rm-jade" />
                  <span>{resendNotice}</span>
                </div>
              )}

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
                <span>{isFa ? "تایید کد و ورود به حساب" : "Verify & Sign In"}</span>
              </button>

              <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                <button
                  type="button"
                  data-testid="resend-otp-btn"
                  disabled={resending || resendCooldownSec > 0}
                  onClick={() => void handleResendOtp()}
                  className="inline-flex items-center gap-1.5 text-rm-accent hover:text-rm-accent-hover disabled:text-rm-subtle disabled:cursor-not-allowed transition-colors"
                >
                  {resending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {resendCooldownSec > 0
                      ? isFa
                        ? `ارسال مجدد (${resendCooldownSec} ثانیه)`
                        : `Resend in ${resendCooldownSec}s`
                      : isFa
                        ? "ارسال مجدد کد به ایمیل"
                        : "Resend Email Code"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleReset}
                  className="text-rm-muted hover:text-rm-ink underline underline-offset-4"
                >
                  {isFa ? "بازگشت به ورود" : "Back to Login"}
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
