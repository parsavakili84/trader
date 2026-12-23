/**
 * SMTP Email Service for Market Radar.
 * Handles Admin login notifications, 2FA OTP dispatch, and SMTP connectivity testing.
 */

import nodemailer, { type Transporter } from "nodemailer";

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  adminEmail: string;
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

  const fromEmail = process.env.SMTP_FROM_EMAIL?.trim();
  const fromName = process.env.SMTP_FROM_NAME?.trim();
  let from = process.env.SMTP_FROM?.trim();
  if (from) {
    from = from.replace(/\\"/g, '"').replace(/^"+|"+$/g, '');
  }
  if (!from && fromEmail) {
    from = fromName ? `"${fromName}" <${fromEmail}>` : fromEmail;
  }
  if (!from) {
    from = `"Market Radar" <${user}>`;
  }

  const adminEmail =
    process.env.NOTIFY_EMAIL?.trim() ||
    process.env.APP_ADMIN_EMAIL?.trim() ||
    user;

  return { host, port, secure, user, pass, from, adminEmail };
}

export function isSmtpConfigured(): boolean {
  return getSmtpConfig() !== null;
}

export function getSmtpStatus(): {
  configured: boolean;
  host: string | null;
  port: number | null;
  from: string | null;
  adminEmailConfigured: boolean;
} {
  const cfg = getSmtpConfig();
  if (!cfg) {
    return {
      configured: false,
      host: null,
      port: null,
      from: null,
      adminEmailConfigured: Boolean(process.env.APP_ADMIN_EMAIL?.trim()),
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
  const sig = `${cfg.host}:${cfg.port}:${cfg.secure}:${cfg.user}`;
  if (cachedTransporter && lastConfigSig === sig) {
    return cachedTransporter;
  }
  cachedTransporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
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

export async function sendAdminLoginNotice(params: {
  username: string;
  email: string;
  ip: string;
  userAgent: string;
  requestId: string;
  approveUrl?: string;
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const cfg = getSmtpConfig();
  if (!cfg) {
    return { ok: false, error: "SMTP server is not configured in environment secrets." };
  }
  const toAdmin = cfg.adminEmail;
  if (!toAdmin) {
    return { ok: false, error: "Admin email (APP_ADMIN_EMAIL) is not configured." };
  }

  const transporter = createTransporter(cfg);
  const subject = `[Market Radar] New Login Approval Request: ${params.username}`;

  const html = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#0B0F17;font-family:sans-serif;color:#E2E8F0;">
  <div style="max-width:540px;margin:0 auto;background:#131A26;border:1px solid #1E293B;border-radius:12px;padding:28px;">
    <h2 style="margin:0 0 16px;color:#F59E0B;font-size:20px;">Market Radar — تایید ورود با رمز دوم مدیر</h2>
    <p style="font-size:14px;color:#94A3B8;margin:0 0 20px;line-height:1.6;">
      یک درخواست ورود مرحله اول (نام کاربری و رمز عبور) را گذرانده و در انتظار <strong>تایید با رمز دوم مدیر</strong> برای ارسال کد یکبارمصرف است.
    </p>
    <div style="background:#0B0F17;border:1px solid #334155;border-radius:8px;padding:16px;margin:0 0 24px;font-size:13px;">
      <p style="margin:4px 0;"><strong style="color:#CBD5E1;">نام کاربری / Username:</strong> ${escapeHtml(params.username)}</p>
      <p style="margin:4px 0;"><strong style="color:#CBD5E1;">ایمیل کاربر / User Email:</strong> ${escapeHtml(params.email)}</p>
      <p style="margin:4px 0;"><strong style="color:#CBD5E1;">آدرس IP:</strong> ${escapeHtml(params.ip)}</p>
      <p style="margin:4px 0;"><strong style="color:#CBD5E1;">شناسه درخواست / Request ID:</strong> <code style="color:#F59E0B;">${escapeHtml(params.requestId)}</code></p>
    </div>
    <div style="background:#1E293B;border-left:4px solid #F59E0B;border-radius:4px;padding:12px;margin:0 0 24px;font-size:12px;color:#CBD5E1;">
      <strong>نکته امنیتی:</strong> جهت تایید، رمز دوم مدیر (متفاوت با رمز اول ورود) الزامی است.
    </div>
    ${
      params.approveUrl
        ? `<div style="text-align:center;margin:28px 0 16px;">
            <a href="${params.approveUrl}" style="background:#10B981;color:#0B0F17;font-weight:bold;font-size:14px;text-decoration:none;padding:12px 28px;border-radius:8px;display:inline-block;">ورود رمز دوم و تایید / Approve with Second Password</a>
           </div>`
        : ""
    }
    <p style="font-size:12px;color:#64748B;margin:20px 0 0;text-align:center;">
      همچنین می‌توانید از طریق پنل مدیریت Market Radar این درخواست را با رمز دوم تایید یا رد فرمایید.
    </p>
  </div>
</body>
</html>`;

  const text = `Market Radar - Login Approval Required\n\n` +
    `A user has requested access:\n` +
    `Username: ${params.username}\n` +
    `Email: ${params.email}\n` +
    `IP: ${params.ip}\n` +
    `Request ID: ${params.requestId}\n\n` +
    (params.approveUrl ? `Approve directly: ${params.approveUrl}\n\n` : "") +
    `You can also approve this in the in-app Admin Console.`;

  try {
    const info = await transporter.sendMail({
      from: cfg.from,
      to: toAdmin,
      subject,
      text,
      html,
    });
    return { ok: true, messageId: info.messageId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

export async function sendUserOtpEmail(params: {
  toEmail: string;
  username: string;
  otpCode: string;
  expiresMinutes: number;
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const cfg = getSmtpConfig();
  if (!cfg) {
    return { ok: false, error: "SMTP server is not configured in environment secrets." };
  }

  const transporter = createTransporter(cfg);
  const subject = `Your Market Radar Access Code: ${params.otpCode}`;

  const html = `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#0B0F17;font-family:sans-serif;color:#E2E8F0;">
  <div style="max-width:500px;margin:0 auto;background:#131A26;border:1px solid #1E293B;border-radius:12px;padding:28px;text-align:center;">
    <h2 style="margin:0 0 12px;color:#F59E0B;font-size:20px;">Market Radar Terminal</h2>
    <p style="font-size:14px;color:#94A3B8;margin:0 0 24px;line-height:1.5;">
      Hello <strong>${escapeHtml(params.username)}</strong>,<br>
      Your login has been approved by the Administrator. Enter this code to unlock the workspace:
    </p>
    <div style="background:#0B0F17;border:1px solid #10B981;border-radius:8px;padding:16px 24px;display:inline-block;margin:0 0 20px;">
      <span style="font-family:monospace;font-size:32px;letter-spacing:6px;font-weight:bold;color:#10B981;">${params.otpCode}</span>
    </div>
    <p style="font-size:12px;color:#64748B;margin:0 0 8px;">
      This code is valid for <strong>${params.expiresMinutes} minutes</strong> and can only be used once.
    </p>
    <p style="font-size:11px;color:#475569;margin:16px 0 0;">
      If you did not attempt to sign in to Market Radar, please notify your administrator immediately.
    </p>
  </div>
</body>
</html>`;

  const text = `Market Radar Access Code\n\n` +
    `Hello ${params.username},\n` +
    `Your login has been approved by the Administrator. Enter this code to unlock:\n\n` +
    `Code: ${params.otpCode}\n\n` +
    `Valid for ${params.expiresMinutes} minutes. If you did not request this, contact your administrator.`;

  try {
    const info = await transporter.sendMail({
      from: cfg.from,
      to: params.toEmail,
      subject,
      text,
      html,
    });
    return { ok: true, messageId: info.messageId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

export async function testSmtpConnection(
  targetEmail?: string
): Promise<{ ok: boolean; error?: string; messageId?: string }> {
  const cfg = getSmtpConfig();
  if (!cfg) {
    return { ok: false, error: "SMTP credentials (SMTP_HOST, SMTP_USER, SMTP_PASS) are not set." };
  }

  try {
    const transporter = createTransporter(cfg);
    await transporter.verify();

    if (targetEmail && targetEmail.includes("@")) {
      const info = await transporter.sendMail({
        from: cfg.from,
        to: targetEmail,
        subject: "[Market Radar] SMTP Test Message",
        text: "This is a test notification confirming your Market Radar SMTP server is active and verified.",
        html: `<p style="font-family:sans-serif;color:#10B981;">Market Radar SMTP connection verified successfully.</p>`,
      });
      return { ok: true, messageId: info.messageId };
    }

    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg };
  }
}

function escapeHtml(val: string): string {
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
