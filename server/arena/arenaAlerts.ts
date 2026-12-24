/**
 * Server-side Email & Telegram Alert Dispatcher for the Autonomous AI Trading Arena.
 *
 * Security invariants:
 * - Bot tokens & chat IDs come STRICTLY from server environment variables (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`).
 * - Never logs, persists, or returns secrets in API responses.
 * - Uses short AbortController timeouts so Render Free Tier never hangs waiting on external webhooks.
 */

import { isSmtpConfigured, sendArenaAlertEmail } from "../emailService";
import type {
  ArenaAlertConfig,
  ArenaAlertEvent,
  ArenaAlertsRuntimeStatus,
} from "../../src/quant/arenaTypes";

function getTelegramConfig(): { botToken: string; chatId: string } | null {
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim() || "";
  if (!botToken || !chatId) return null;
  return { botToken, chatId };
}

export function getArenaAlertsRuntimeStatus(): ArenaAlertsRuntimeStatus {
  return {
    emailConfigured: isSmtpConfigured(),
    telegramConfigured: getTelegramConfig() !== null,
  };
}

async function sendTelegramMessage(text: string): Promise<{ ok: boolean; error?: string }> {
  const cfg = getTelegramConfig();
  if (!cfg) {
    return { ok: false, error: "Telegram bot is not configured (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID)." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: cfg.chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { ok: false, error: `Telegram HTTP ${res.status}: ${body.slice(0, 140)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Telegram dispatch error." };
  } finally {
    clearTimeout(timer);
  }
}

export function shouldDispatchArenaEvent(ev: ArenaAlertEvent, cfg: ArenaAlertConfig): boolean {
  if (!cfg.enabled) return false;
  if (cfg.notifyChampionOnly && !ev.isChampion && ev.kind !== "EVOLUTION" && ev.kind !== "BANKRUPTCY") {
    return false;
  }
  switch (ev.kind) {
    case "TRADE_OPEN":
      return cfg.notifyOnOpen;
    case "TRADE_CLOSE":
    case "LIQUIDATION":
      return cfg.notifyOnClose;
    case "EVOLUTION":
      return cfg.notifyOnEvolution;
    case "BANKRUPTCY":
      return cfg.notifyOnBankruptcy;
    default:
      return false;
  }
}

export async function dispatchArenaEvents(
  events: ArenaAlertEvent[],
  cfg: ArenaAlertConfig
): Promise<void> {
  if (!cfg.enabled || events.length === 0) return;
  const eligible = events.filter((ev) => shouldDispatchArenaEvent(ev, cfg)).slice(0, 6);
  if (eligible.length === 0) return;

  const status = getArenaAlertsRuntimeStatus();
  const doEmail = cfg.emailEnabled && status.emailConfigured;
  const doTg = cfg.telegramEnabled && status.telegramConfigured;
  if (!doEmail && !doTg) return;

  const tasks: Promise<unknown>[] = [];

  if (doTg) {
    const lines = eligible.map((ev) => `[Arena] ${ev.titleEn}\n${ev.bodyEn}`);
    const message = `${lines.join("\n\n")}\n\nMarket Radar AI Arena (simulation on real prices · not financial advice)`;
    tasks.push(
      sendTelegramMessage(message.slice(0, 3900)).catch((err) => {
        console.warn("[arenaAlerts] telegram failed:", err instanceof Error ? err.message : err);
      })
    );
  }

  if (doEmail) {
    const top = eligible[0];
    const accent =
      top.severity === "BULLISH"
        ? "emerald"
        : top.severity === "BEARISH"
          ? "rose"
          : top.severity === "WARNING"
            ? "amber"
            : "sky";
    const subject =
      eligible.length === 1
        ? `[Market Radar Arena] ${top.titleEn}`
        : `[Market Radar Arena] ${eligible.length} New Events (${top.titleEn})`;
    const bodyLines = eligible.flatMap((ev) => [
      `${ev.titleEn} (${ev.tsUtc.slice(11, 19)} UTC)`,
      ev.bodyEn,
    ]);
    tasks.push(
      sendArenaAlertEmail({
        subject,
        title: top.titleEn,
        bodyLines,
        accent,
      }).catch((err) => {
        console.warn("[arenaAlerts] email failed:", err instanceof Error ? err.message : err);
      })
    );
  }

  await Promise.allSettled(tasks);
}

export async function sendArenaTestAlert(cfg: ArenaAlertConfig): Promise<{
  email: { attempted: boolean; ok: boolean; error?: string };
  telegram: { attempted: boolean; ok: boolean; error?: string };
}> {
  const status = getArenaAlertsRuntimeStatus();
  const emailRes: { attempted: boolean; ok: boolean; error?: string } = {
    attempted: false,
    ok: false,
  };
  const tgRes: { attempted: boolean; ok: boolean; error?: string } = {
    attempted: false,
    ok: false,
  };

  if (cfg.emailEnabled && status.emailConfigured) {
    emailRes.attempted = true;
    const r = await sendArenaAlertEmail({
      subject: "[Market Radar Arena] Test Alert Confirmed",
      title: "AI Trading Arena — Alert Channel Active",
      bodyLines: [
        "Email delivery for Champion trades, liquidations, and generation evolution is active.",
        `Timestamp: ${new Date().toISOString()}`,
      ],
      accent: "emerald",
    });
    emailRes.ok = r.ok;
    if (r.error) emailRes.error = r.error;
  } else if (!status.emailConfigured) {
    emailRes.error = "SMTP / EMAIL_WEBHOOK_URL not configured on server.";
  }

  if (cfg.telegramEnabled && status.telegramConfigured) {
    tgRes.attempted = true;
    const r = await sendTelegramMessage(
      `[Market Radar Arena] Test Alert Confirmed\nTelegram delivery for Champion trades, liquidations, and evolution is active.\nUTC: ${new Date().toISOString()}`
    );
    tgRes.ok = r.ok;
    if (r.error) tgRes.error = r.error;
  } else if (!status.telegramConfigured) {
    tgRes.error = "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not configured on server.";
  }

  return { email: emailRes, telegram: tgRes };
}
