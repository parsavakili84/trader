/**
 * SMTP & HTTPS-Webhook Email Service for Market Radar.
 * Handles Admin login notifications, 2FA OTP dispatch, Arena/FVG alerts,
 * Admin custom/broadcast emails, template overrides, and persistent delivery logging.
 */

import nodemailer, { type Transporter } from "nodemailer";
import type {
  AdminEmailSettings,
  EmailAccent,
  EmailCategory,
  EmailLogItem,
} from "../src/lib/adminTypes";

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  adminEmail: string;
}

type EmailRuntimeConfigProvider = () => AdminEmailSettings | null;
type EmailDeliveryRecorder = (entry: Omit<EmailLogItem, "id" | "timestampUtc">) => void;

let runtimeConfigProvider: EmailRuntimeConfigProvider | null = null;
let deliveryRecorder: EmailDeliveryRecorder | null = null;

export function setEmailRuntimeConfigProvider(fn: EmailRuntimeConfigProvider | null): void {
  runtimeConfigProvider = fn;
}

export function setEmailDeliveryRecorder(fn: EmailDeliveryRecorder | null): void {
  deliveryRecorder = fn;
}

function getRuntimeEmailSettings(): AdminEmailSettings | null {
  try {
    return runtimeConfigProvider ? runtimeConfigProvider() : null;
  } catch {
    return null;
  }
}

function recordDelivery(entry: Omit<EmailLogItem, "id" | "timestampUtc">): void {
  try {
    deliveryRecorder?.(entry);
  } catch {
    // Never break email delivery if logging fails
  }
}

function interpolateTemplate(tpl: string, vars: Record<string, string>): string {
  let out = tpl;
  for (const [key, val] of Object.entries(vars)) {
    out = out.split(`{{${key}}}`).join(val);
  }
  return out;
}

function checkCategoryAllowed(category: EmailCategory): { allowed: boolean; reason?: string } {
  if (category === "smtp_test") return { allowed: true };
  const isAutomated =
    category === "arena_alert" ||
    category === "fvg_signal" ||
    category === "admin_login_notice";
  const rt = getRuntimeEmailSettings();
  if (!rt) {
    // Automated/background emails are strictly OFF until Admin Control config explicitly enables them
    if (isAutomated) {
      return {
        allowed: false,
        reason: `Automated email '${category}' is OFF by default until enabled by Admin.`,
      };
    }
    return { allowed: true };
  }
  if (!rt.masterEnabled) {
    return { allowed: false, reason: "Email sending is globally paused in Admin Panel." };
  }
  if (rt.categories[category] !== true) {
    return { allowed: false, reason: `Email category '${category}' is disabled in Admin Panel.` };
  }
  if (rt.templates?.[category]?.enabled === false) {
    return { allowed: false, reason: `Email template '${category}' is disabled in Admin Panel.` };
  }
  return { allowed: true };
}

export function getSmtpConfig(): SmtpConfig | null {
  const host = process.env.SMTP_HOST?.trim() || "";
  const user = process.env.SMTP_USER?.trim() || "";
  const pass = process.env.SMTP_PASS?.trim() || "";
  if (!host || !user || !pass) return null;

  const rawPort = Number(process.env.SMTP_PORT?.trim());
  const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 587;
  const rawSecure = process.env.SMTP_SECURE?.trim().toLowerCase();
  const secure =
    rawSecure === "true" ||
    (rawSecure !== "false" && rawSecure !== "auto" && port === 465) ||
    (rawSecure === "auto" && port === 465);

  const rt = getRuntimeEmailSettings();
  const fromEmail = process.env.SMTP_FROM_EMAIL?.trim() || user;
  const fromName = rt?.fromNameOverride?.trim() || process.env.SMTP_FROM_NAME?.trim() || "";
  let from = process.env.SMTP_FROM?.trim();
  if (from) {
    from = from.replace(/\\"/g, '"').replace(/^"+|"+$/g, "");
  }
  if (rt?.fromNameOverride?.trim()) {
    const cleanName = rt.fromNameOverride.trim().replace(/["\r\n]/g, "");
    from = `"${cleanName}" <${fromEmail}>`;
  } else if (!from && fromEmail) {
    from = fromName ? `"${fromName}" <${fromEmail}>` : fromEmail;
  }
  if (!from) {
    from = `"Market Radar" <${user}>`;
  }

  const adminEmail =
    rt?.notifyEmailOverride?.trim() ||
    process.env.NOTIFY_EMAIL?.trim() ||
    process.env.APP_ADMIN_EMAIL?.trim() ||
    user;

  return { host, port, secure, user, pass, from, adminEmail };
}

interface EmailWebhookConfig {
  url: string;
  secret: string;
  fromName: string;
  adminEmail: string;
}

export function resolveAdminEmail(): string {
  const rt = getRuntimeEmailSettings();
  return (
    rt?.notifyEmailOverride?.trim() ||
    process.env.NOTIFY_EMAIL?.trim() ||
    process.env.APP_ADMIN_EMAIL?.trim() ||
    process.env.SMTP_USER?.trim() ||
    process.env.SMTP_FROM_EMAIL?.trim() ||
    ""
  );
}

function getWebhookConfig(): EmailWebhookConfig | null {
  const url = process.env.EMAIL_WEBHOOK_URL?.trim() || "";
  if (!url) return null;
  const secret = process.env.EMAIL_WEBHOOK_SECRET?.trim() || "";
  const rt = getRuntimeEmailSettings();
  const fromName =
    rt?.fromNameOverride?.trim() || process.env.SMTP_FROM_NAME?.trim() || "Market Radar";
  return { url, secret, fromName, adminEmail: resolveAdminEmail() };
}

export function isSmtpConfigured(): boolean {
  return getWebhookConfig() !== null || getSmtpConfig() !== null;
}

export function getSmtpStatus(): {
  configured: boolean;
  host: string | null;
  port: number | null;
  from: string | null;
  adminEmailConfigured: boolean;
} {
  const wh = getWebhookConfig();
  if (wh) {
    return {
      configured: true,
      host: "https-webhook",
      port: 443,
      from: wh.fromName,
      adminEmailConfigured: Boolean(wh.adminEmail),
    };
  }
  const cfg = getSmtpConfig();
  if (!cfg) {
    return {
      configured: false,
      host: null,
      port: null,
      from: null,
      adminEmailConfigured: Boolean(resolveAdminEmail()),
    };
  }
  return {
    configured: true,
    host: cfg.host,
    port: cfg.port,
    from: cfg.from,
    adminEmailConfigured: Boolean(cfg.adminEmail),
  };
}

let cachedTransporter: Transporter | null = null;
let lastConfigSig = "";

function createTransporter(cfg: SmtpConfig): Transporter {
  const sig = cfg.host + ":" + cfg.port + ":" + cfg.secure + ":" + cfg.user;
  if (cachedTransporter && lastConfigSig === sig) {
    return cachedTransporter;
  }
  cachedTransporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    auth: {
      user: cfg.user,
      pass: cfg.pass,
    },
    tls: {
      rejectUnauthorized: process.env.NODE_ENV === "production",
    },
  });
  lastConfigSig = sig;
  return cachedTransporter;
}

async function dispatchEmail(payload: {
  to: string;
  subject: string;
  text: string;
  html: string;
  category: EmailCategory;
  actor?: string;
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const policy = checkCategoryAllowed(payload.category);
  if (!policy.allowed) {
    // Avoid flooding delivery history with routine background bot ticks when bot alerts are OFF
    if (payload.category !== "arena_alert" && payload.category !== "fvg_signal") {
      recordDelivery({
        category: payload.category,
        to: payload.to,
        subject: payload.subject,
        status: "skipped",
        error: policy.reason,
        actor: payload.actor,
      });
    }
    return { ok: false, error: policy.reason };
  }

  const wh = getWebhookConfig();
  if (wh) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(wh.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: wh.secret,
          to: payload.to,
          subject: payload.subject,
          text: payload.text,
          html: payload.html,
          fromName: wh.fromName,
        }),
        redirect: "follow",
        signal: controller.signal,
      });
      const rawText = await res.text();
      if (!res.ok) {
        const errMsg = "Email webhook HTTP " + res.status + ": " + rawText.slice(0, 160);
        recordDelivery({
          category: payload.category,
          to: payload.to,
          subject: payload.subject,
          status: "failed",
          error: errMsg,
          actor: payload.actor,
        });
        return { ok: false, error: errMsg };
      }
      let parsed: { ok?: boolean; error?: string } | null = null;
      try {
        parsed = JSON.parse(rawText) as { ok?: boolean; error?: string };
      } catch {
        const errMsg =
          "Email webhook returned non-JSON response (set Apps Script Web App access to Anyone).";
        recordDelivery({
          category: payload.category,
          to: payload.to,
          subject: payload.subject,
          status: "failed",
          error: errMsg,
          actor: payload.actor,
        });
        return { ok: false, error: errMsg };
      }
      if (!parsed?.ok) {
        const errMsg = parsed?.error || "Email webhook rejected the request.";
        recordDelivery({
          category: payload.category,
          to: payload.to,
          subject: payload.subject,
          status: "failed",
          error: errMsg,
          actor: payload.actor,
        });
        return { ok: false, error: errMsg };
      }
      const messageId = "webhook-" + Date.now();
      recordDelivery({
        category: payload.category,
        to: payload.to,
        subject: payload.subject,
        status: "sent",
        messageId,
        actor: payload.actor,
      });
      return { ok: true, messageId };
    } catch (err) {
      const msg = "Email webhook error: " + (err instanceof Error ? err.message : String(err));
      recordDelivery({
        category: payload.category,
        to: payload.to,
        subject: payload.subject,
        status: "failed",
        error: msg,
        actor: payload.actor,
      });
      return { ok: false, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  const cfg = getSmtpConfig();
  if (!cfg) {
    const errMsg = "Email server is not configured in environment secrets.";
    recordDelivery({
      category: payload.category,
      to: payload.to,
      subject: payload.subject,
      status: "failed",
      error: errMsg,
      actor: payload.actor,
    });
    return { ok: false, error: errMsg };
  }
  try {
    const transporter = createTransporter(cfg);
    const info = await transporter.sendMail({
      from: cfg.from,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
    });
    recordDelivery({
      category: payload.category,
      to: payload.to,
      subject: payload.subject,
      status: "sent",
      messageId: info.messageId,
      actor: payload.actor,
    });
    return { ok: true, messageId: info.messageId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordDelivery({
      category: payload.category,
      to: payload.to,
      subject: payload.subject,
      status: "failed",
      error: msg,
      actor: payload.actor,
    });
    return { ok: false, error: msg };
  }
}

export async function sendAdminLoginNotice(params: {
  username: string;
  email: string;
  ip: string;
  userAgent: string;
  requestId: string;
  approveUrl?: string;
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  if (!isSmtpConfigured()) {
    return { ok: false, error: "Email server is not configured in environment secrets." };
  }
  const toAdmin = resolveAdminEmail();
  if (!toAdmin) {
    return { ok: false, error: "Admin email (APP_ADMIN_EMAIL) is not configured." };
  }

  const tpl = getRuntimeEmailSettings()?.templates?.admin_login_notice;
  const subject = interpolateTemplate(
    tpl?.subjectTemplate?.trim() || "[Market Radar] New Login Approval Request: {{username}}",
    { username: params.username, email: params.email }
  );
  const heading =
    tpl?.heading?.trim() || "Market Radar — تایید ورود در پنل ادمین";
  const footerNote =
    tpl?.footerNote?.trim() ||
    "در صورت باز نشدن دکمه، مستقیماً وارد پنل مدیریت Market Radar شوید و از بخش «مدیریت کاربران و تایید ورود» اقدام کنید.";

  const safeApproveUrl =
    params.approveUrl && /^https?:\/\//i.test(params.approveUrl.trim())
      ? params.approveUrl.trim()
      : "";

  const html = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#0B0F17;font-family:sans-serif;color:#E2E8F0;">
  <div style="max-width:540px;margin:0 auto;background:#131A26;border:1px solid #1E293B;border-radius:12px;padding:28px;">
    <h2 style="margin:0 0 16px;color:#F59E0B;font-size:20px;">${escapeHtml(heading)}</h2>
    <p style="font-size:14px;color:#94A3B8;margin:0 0 20px;line-height:1.6;">
      یک درخواست ورود مرحله اول (نام کاربری و رمز عبور) را گذرانده و در انتظار <strong>تایید شما در پنل ادمین</strong> برای ارسال کد یکبارمصرف است.
    </p>
    <div style="background:#0B0F17;border:1px solid #334155;border-radius:8px;padding:16px;margin:0 0 24px;font-size:13px;">
      <p style="margin:4px 0;"><strong style="color:#CBD5E1;">نام کاربری / Username:</strong> ${escapeHtml(params.username)}</p>
      <p style="margin:4px 0;"><strong style="color:#CBD5E1;">ایمیل کاربر / User Email:</strong> ${escapeHtml(params.email)}</p>
      <p style="margin:4px 0;"><strong style="color:#CBD5E1;">آدرس IP:</strong> ${escapeHtml(params.ip)}</p>
      <p style="margin:4px 0;"><strong style="color:#CBD5E1;">شناسه درخواست / Request ID:</strong> <code style="color:#F59E0B;">${escapeHtml(params.requestId)}</code></p>
    </div>
    <div style="background:#1E293B;border-left:4px solid #F59E0B;border-radius:4px;padding:12px;margin:0 0 24px;font-size:12px;color:#CBD5E1;">
      <strong>راهنما:</strong> با کلیک روی دکمه زیر وارد بخش مدیریت کاربران در سایت اصلی می‌شوید و می‌توانید با یک کلیک درخواست را تایید یا رد کنید.
    </div>
    ${
      safeApproveUrl
        ? `<div style="text-align:center;margin:28px 0 16px;">
            <a href="${escapeHtml(safeApproveUrl)}" style="background:#10B981;color:#0B0F17;font-weight:bold;font-size:14px;text-decoration:none;padding:12px 28px;border-radius:8px;display:inline-block;">ورود به پنل ادمین و تایید / Open Admin Panel &amp; Approve</a>
           </div>`
        : ""
    }
    <p style="font-size:12px;color:#64748B;margin:20px 0 0;text-align:center;">
      ${escapeHtml(footerNote)}
    </p>
  </div>
</body>
</html>`;

  const text =
    `${heading}\n\n` +
    `A user has requested access:\n` +
    `Username: ${params.username}\n` +
    `Email: ${params.email}\n` +
    `IP: ${params.ip}\n` +
    `Request ID: ${params.requestId}\n\n` +
    (safeApproveUrl ? `Open Admin Panel to approve: ${safeApproveUrl}\n\n` : "") +
    footerNote;

  return dispatchEmail({
    to: toAdmin,
    subject,
    text,
    html,
    category: "admin_login_notice",
    actor: "system",
  });
}

export async function sendUserOtpEmail(params: {
  toEmail: string;
  username: string;
  otpCode: string;
  expiresMinutes: number;
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  if (!isSmtpConfigured()) {
    return { ok: false, error: "Email server is not configured in environment secrets." };
  }
  const tpl = getRuntimeEmailSettings()?.templates?.user_otp;
  const subject = interpolateTemplate(
    tpl?.subjectTemplate?.trim() || "Your Market Radar Access Code: {{otpCode}}",
    { username: params.username, otpCode: params.otpCode }
  );
  const heading = tpl?.heading?.trim() || "Market Radar Terminal";
  const footerNote =
    tpl?.footerNote?.trim() ||
    "If you did not attempt to sign in to Market Radar, please notify your administrator immediately.";

  const html = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#0B0F17;font-family:sans-serif;color:#E2E8F0;">
  <div style="max-width:500px;margin:0 auto;background:#131A26;border:1px solid #1E293B;border-radius:12px;padding:28px;text-align:center;">
    <h2 style="margin:0 0 12px;color:#F59E0B;font-size:20px;">${escapeHtml(heading)}</h2>
    <p style="font-size:14px;color:#94A3B8;margin:0 0 8px;line-height:1.6;">
      سلام <strong>${escapeHtml(params.username)}</strong>، کد یکبارمصرف ورود شما به سامانه:
    </p>
    <p style="font-size:13px;color:#94A3B8;margin:0 0 22px;line-height:1.5;">
      Hello <strong>${escapeHtml(params.username)}</strong>, enter this 6-digit verification code to complete your sign-in:
    </p>
    <div style="background:#0B0F17;border:1px solid #10B981;border-radius:8px;padding:16px 24px;display:inline-block;margin:0 0 20px;">
      <span style="font-family:monospace;font-size:32px;letter-spacing:6px;font-weight:bold;color:#10B981;">${escapeHtml(params.otpCode)}</span>
    </div>
    <p style="font-size:12px;color:#64748B;margin:0 0 8px;">
      این کد به مدت <strong>${params.expiresMinutes} دقیقه</strong> معتبر است و فقط یک‌بار قابل استفاده می‌باشد.<br>
      Valid for <strong>${params.expiresMinutes} minutes</strong> (single use).
    </p>
    <p style="font-size:11px;color:#475569;margin:16px 0 0;">
      ${escapeHtml(footerNote)}
    </p>
  </div>
</body>
</html>`;

  const text =
    `${heading}\n\n` +
    `Hello ${params.username},\n` +
    `Enter this 6-digit verification code to complete your sign-in:\n\n` +
    `Code: ${params.otpCode}\n\n` +
    `Valid for ${params.expiresMinutes} minutes (single use). ${footerNote}`;

  return dispatchEmail({
    to: params.toEmail,
    subject,
    text,
    html,
    category: "user_otp",
    actor: "system",
  });
}

export async function testSmtpConnection(
  targetEmail?: string,
  actor = "admin"
): Promise<{ ok: boolean; error?: string; messageId?: string }> {
  const wh = getWebhookConfig();
  if (wh) {
    const recipient = targetEmail && targetEmail.includes("@") ? targetEmail : wh.adminEmail;
    if (!recipient) {
      return { ok: true, messageId: "webhook-configured" };
    }
    return dispatchEmail({
      to: recipient,
      subject: "[Market Radar] Email Webhook Test Message",
      text: "This is a test notification confirming your Market Radar HTTPS email webhook is active and verified.",
      html: '<p style="font-family:sans-serif;color:#10B981;">Market Radar HTTPS email webhook verified successfully.</p>',
      category: "smtp_test",
      actor,
    });
  }

  const cfg = getSmtpConfig();
  if (!cfg) {
    return {
      ok: false,
      error: "Email credentials (EMAIL_WEBHOOK_URL or SMTP_HOST/USER/PASS) are not set.",
    };
  }

  try {
    const transporter = createTransporter(cfg);
    await transporter.verify();

    if (targetEmail && targetEmail.includes("@")) {
      return dispatchEmail({
        to: targetEmail,
        subject: "[Market Radar] SMTP Test Message",
        text: "This is a test notification confirming your Market Radar SMTP server is active and verified.",
        html: '<p style="font-family:sans-serif;color:#10B981;">Market Radar SMTP connection verified successfully.</p>',
        category: "smtp_test",
        actor,
      });
    }

    recordDelivery({
      category: "smtp_test",
      to: cfg.adminEmail || cfg.user,
      subject: "[Market Radar] SMTP Verify Handshake",
      status: "sent",
      messageId: "smtp-verify-ok",
      actor,
    });
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordDelivery({
      category: "smtp_test",
      to: targetEmail || cfg.adminEmail || cfg.user,
      subject: "[Market Radar] SMTP Verify Handshake",
      status: "failed",
      error: msg,
      actor,
    });
    return { ok: false, error: msg };
  }
}

export async function sendArenaAlertEmail(params: {
  subject: string;
  title: string;
  bodyLines: string[];
  accent?: EmailAccent;
  category?: "arena_alert" | "fvg_signal";
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  if (!isSmtpConfigured()) {
    return { ok: false, error: "Email server is not configured in environment secrets." };
  }
  const toAdmin = resolveAdminEmail();
  if (!toAdmin) {
    return { ok: false, error: "Admin email (NOTIFY_EMAIL or APP_ADMIN_EMAIL) is not configured." };
  }

  const category = params.category ?? "arena_alert";
  const tpl = getRuntimeEmailSettings()?.templates?.[category];
  const footerNote =
    tpl?.footerNote?.trim() ||
    "Market Radar AI Trading Arena (simulation on real market prices — not financial advice).";

  const colorMap: Record<EmailAccent, string> = {
    emerald: "#10B981",
    rose: "#F43F5E",
    amber: "#F59E0B",
    sky: "#38BDF8",
  };
  const accentHex = colorMap[params.accent ?? "sky"];
  const safeLines = params.bodyLines
    .map((l) => `<p style="margin:6px 0;color:#CBD5E1;font-size:13px;line-height:1.5;">${escapeHtml(l)}</p>`)
    .join("");
  const html = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#0B0F17;font-family:sans-serif;color:#E2E8F0;">
  <div style="max-width:540px;margin:0 auto;background:#131A26;border:1px solid #1E293B;border-top:3px solid ${accentHex};border-radius:10px;padding:24px;">
    <h2 style="margin:0 0 12px;color:${accentHex};font-size:18px;">${escapeHtml(params.title)}</h2>
    ${safeLines}
    <p style="font-size:11px;color:#64748B;margin:18px 0 0;border-top:1px solid #1E293B;padding-top:10px;">
      ${escapeHtml(footerNote)}
    </p>
  </div>
</body>
</html>`;
  const text = `${params.title}\n\n${params.bodyLines.join("\n")}\n\n${footerNote}`;
  return dispatchEmail({
    to: toAdmin,
    subject: params.subject,
    text,
    html,
    category,
    actor: "system",
  });
}

export async function sendCustomAdminEmail(params: {
  to: string;
  subject: string;
  title: string;
  body: string;
  accent?: EmailAccent;
  actor: string;
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  if (!isSmtpConfigured()) {
    return { ok: false, error: "Email server is not configured in environment secrets." };
  }
  const tpl = getRuntimeEmailSettings()?.templates?.admin_broadcast;
  const footerNote =
    tpl?.footerNote?.trim() || "Sent via Market Radar Administration Control Center.";
  const colorMap: Record<EmailAccent, string> = {
    emerald: "#10B981",
    rose: "#F43F5E",
    amber: "#F59E0B",
    sky: "#38BDF8",
  };
  const accentHex = colorMap[params.accent ?? "amber"];
  const lines = params.body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const safeHtmlLines =
    lines.length > 0
      ? lines
          .map(
            (l) =>
              `<p style="margin:8px 0;color:#E2E8F0;font-size:14px;line-height:1.7;">${escapeHtml(l)}</p>`
          )
          .join("")
      : `<p style="margin:8px 0;color:#E2E8F0;font-size:14px;">${escapeHtml(params.body)}</p>`;

  const html = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#0B0F17;font-family:sans-serif;color:#E2E8F0;">
  <div style="max-width:560px;margin:0 auto;background:#131A26;border:1px solid #1E293B;border-top:3px solid ${accentHex};border-radius:12px;padding:28px;">
    <h2 style="margin:0 0 14px;color:${accentHex};font-size:19px;">${escapeHtml(params.title || params.subject)}</h2>
    <div>${safeHtmlLines}</div>
    <p style="font-size:11px;color:#64748B;margin:22px 0 0;border-top:1px solid #1E293B;padding-top:12px;">
      ${escapeHtml(footerNote)}
    </p>
  </div>
</body>
</html>`;

  const text = `${params.title || params.subject}\n\n${params.body}\n\n${footerNote}`;
  return dispatchEmail({
    to: params.to,
    subject: params.subject,
    text,
    html,
    category: "admin_broadcast",
    actor: params.actor,
  });
}

function escapeHtml(val: string): string {
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
