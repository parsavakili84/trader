import React, { useState } from "react";
import { X, Bell, Send, Copy, Check, ShieldCheck, Music2 } from "lucide-react";
import type { ConfluenceVerdict, NotificationSettings } from "../quant/types";

interface AlertSettingsModalProps {
  open: boolean;
  onClose: () => void;
  lang: "en" | "fa";
  symbol: string;
  timeframe: string;
  verdict: ConfluenceVerdict | null;
  notificationsEnabled: boolean;
  soundEnabled: boolean;
  settings: NotificationSettings;
  onToggleNotifications: () => void;
  onToggleSound: () => void;
  onOpenAudioCustomizer?: () => void;
  onUpdateSettings: (next: NotificationSettings) => void;
  onSendTestAlert: () => void;
}

export const AlertSettingsModal: React.FC<AlertSettingsModalProps> = ({
  open,
  onClose,
  lang,
  symbol,
  timeframe,
  verdict,
  notificationsEnabled,
  soundEnabled,
  settings,
  onToggleNotifications,
  onToggleSound,
  onOpenAudioCustomizer,
  onUpdateSettings,
  onSendTestAlert,
}) => {
  const [copied, setCopied] = useState(false);
  if (!open) return null;

  const isFa = lang === "fa";
  const previewText = verdict
    ? [
        `[Radar Market · Read-Only] ${symbol} (${timeframe.toUpperCase()})`,
        `Verdict: ${verdict.direction} | Tier: ${verdict.tier} | Score: ${verdict.score}/100`,
        verdict.structureLinkedFvgAlert
          ? `FVG: ${verdict.structureLinkedFvgAlert.lifecycle} ${verdict.structureLinkedFvgAlert.parentType}·FVG [$${verdict.structureLinkedFvgAlert.zoneLow.toFixed(2)}–$${verdict.structureLinkedFvgAlert.zoneHigh.toFixed(2)}]`
          : `Zone: [$${verdict.zoneLow.toFixed(2)}–$${verdict.zoneHigh.toFixed(2)}]`,
        `Invalidation: ${verdict.invalidationConditionEn}`,
        verdict.weekendGapRisk ? "Caution: WEEKEND_GAP_RISK" : "",
        "Hypothetical read-only research metrics — not financial advice.",
      ]
        .filter(Boolean)
        .join("\n")
    : `[Radar Market · Read-Only] ${symbol} (${timeframe.toUpperCase()}) · Waiting for scan snapshot.`;

  const handleCopyPreview = async () => {
    try {
      await navigator.clipboard.writeText(previewText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable in restricted environments
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="alert-settings-title"
      data-testid="alert-settings-modal"
    >
      <div
        dir={isFa ? "rtl" : "ltr"}
        className="w-full max-w-lg rounded-xl border border-[#2F2A24] bg-[#1A1816] p-5 shadow-2xl space-y-4 text-xs text-[#F2ECE1]"
      >
        <div className="flex items-center justify-between border-b border-[#2F2A24] pb-3">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-[#D4A44A] shrink-0" />
            <h2 id="alert-settings-title" className="font-display text-base font-bold text-[#F2ECE1]">
              {isFa
                ? "تنظیمات هشدار دسکتاپ و پیش‌نمایش تلگرام (فقط خواندنی)"
                : "Alert & Telegram Notification Settings (Read-Only)"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            data-testid="close-alert-settings-btn"
            aria-label={isFa ? "بستن" : "Close"}
            className="rounded-md border border-[#2F2A24] bg-[#141210] p-1 text-[#847A6C] hover:text-[#F2ECE1]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Desktop & Sound toggles */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={onToggleNotifications}
            aria-pressed={notificationsEnabled}
            className={`flex items-center justify-between rounded-md border px-3 py-2 text-left transition-colors ${
              notificationsEnabled
                ? "border-[#2F9E7F]/50 bg-[#2F9E7F]/12 text-[#6FD4B8]"
                : "border-[#2F2A24] bg-[#141210] text-[#847A6C]"
            }`}
          >
            <span>{isFa ? "نوتیفیکیشن دسکتاپ" : "Desktop Alerts"}</span>
            <span dir="ltr" className="font-mono text-[11px] font-semibold">
              {notificationsEnabled ? "ON" : "OFF"}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleSound}
            aria-pressed={soundEnabled}
            className={`flex items-center justify-between rounded-md border px-3 py-2 text-left transition-colors ${
              soundEnabled
                ? "border-[#D4A44A]/50 bg-[#D4A44A]/12 text-[#E2B862]"
                : "border-[#2F2A24] bg-[#141210] text-[#847A6C]"
            }`}
          >
            <span>{isFa ? "هشدار صوتی (Web Audio)" : "Sound Chimes"}</span>
            <span dir="ltr" className="font-mono text-[11px] font-semibold">
              {soundEnabled ? "ON" : "OFF"}
            </span>
          </button>
        </div>

        {onOpenAudioCustomizer && (
          <button
            type="button"
            onClick={onOpenAudioCustomizer}
            data-testid="modal-open-audio-customizer-btn"
            className="w-full flex items-center justify-between rounded-md border border-[#2F2A24] bg-[#141210] px-3 py-2 text-[#F2ECE1] hover:border-[#D4A44A]/60 hover:text-[#E2B862] transition-colors"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Music2 className="h-3.5 w-3.5 text-[#D4A44A]" />
              {isFa
                ? "شخصی‌سازی زنگ‌ها و فرکانس هشدار صوتی"
                : "Customize Chime Tones & Frequencies"}
            </span>
            <span className="font-mono text-[10.5px] text-[#E2B862]">
              {isFa ? "باز کردن" : "Configure"}
            </span>
          </button>
        )}

        {/* Smart Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-md border border-[#2F2A24] bg-[#141210] p-3">
          <label className="space-y-1">
            <span className="block text-[11px] text-[#847A6C]">
              {isFa ? "حداقل سطح هم‌گرایی" : "Minimum Tier"}
            </span>
            <select
              data-testid="modal-notif-tier-select"
              value={settings.minTier}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  minTier: e.target.value as NotificationSettings["minTier"],
                })
              }
              className="w-full rounded border border-[#2F2A24] bg-[#1A1816] px-2 py-1.5 text-xs text-[#F2ECE1]"
            >
              <option value="TIER_1_ONLY">{isFa ? "فقط سطح ۱ (Tier 1)" : "Tier 1 Only"}</option>
              <option value="TIER_1_AND_2">
                {isFa ? "سطح ۱ و ۲ (Tier 1 & 2)" : "Tier 1 & Tier 2"}
              </option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] text-[#847A6C]">
              {isFa ? "فیلتر سشن معاملاتی" : "Session Filter"}
            </span>
            <select
              data-testid="modal-notif-session-select"
              value={settings.sessionFilter}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  sessionFilter: e.target.value as NotificationSettings["sessionFilter"],
                })
              }
              className="w-full rounded border border-[#2F2A24] bg-[#1A1816] px-2 py-1.5 text-xs text-[#F2ECE1]"
            >
              <option value="LONDON_NY_ONLY">
                {isFa ? "فقط سشن لندن/نیویورک" : "London / NY Only"}
              </option>
              <option value="ALL_HOURS">{isFa ? "تمام ساعات (شامل آسیا)" : "All Hours"}</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] text-[#847A6C]">
              {isFa ? "فاصله تکرار ناحیه" : "Zone Cooldown"}
            </span>
            <select
              value={settings.cooldownMinutes}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  cooldownMinutes: Number(e.target.value) || 30,
                })
              }
              className="w-full rounded border border-[#2F2A24] bg-[#1A1816] px-2 py-1.5 text-xs text-[#F2ECE1]"
            >
              <option value={15}>15 min</option>
              <option value={30}>30 min</option>
              <option value={60}>60 min</option>
            </select>
          </label>
        </div>

        <label className="flex items-center gap-2 text-xs text-[#A69B8A] cursor-pointer">
          <input
            type="checkbox"
            checked={settings.bearishReversalOverride}
            onChange={(e) =>
              onUpdateSettings({ ...settings, bearishReversalOverride: e.target.checked })
            }
            className="rounded border-[#2F2A24] bg-[#121110] accent-[#C85A4E]"
          />
          <span>
            {isFa
              ? "اولویت اضطراری برای هشدار ریزش (HIGH_WARNING Bearish Reversal)"
              : "Priority override for HIGH_WARNING Bearish Reversal alerts"}
          </span>
        </label>

        {/* Read-Only Telegram / Webhook Message Preview */}
        <div className="space-y-1.5 rounded-md border border-[#2F2A24] bg-[#141210] p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-semibold text-[#F2ECE1]">
              <Send className="h-3.5 w-3.5 text-[#D4A44A]" />
              <span>
                {isFa ? "پیش‌نمایش پیام تلگرام (فقط‌خواندنی)" : "Read-Only Telegram Dispatch Preview"}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyPreview()}
              className="inline-flex items-center gap-1 rounded border border-[#2F2A24] bg-[#1A1816] px-2 py-0.5 text-[11px] text-[#A69B8A] hover:text-[#F2ECE1]"
            >
              {copied ? <Check className="h-3 w-3 text-[#2F9E7F]" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? (isFa ? "کپی شد" : "Copied") : isFa ? "کپی متن" : "Copy"}</span>
            </button>
          </div>
          <pre
            dir="ltr"
            className="overflow-x-auto rounded border border-[#2F2A24] bg-[#121110] p-2.5 text-[11px] font-mono text-[#A69B8A] whitespace-pre-wrap"
          >
            {previewText}
          </pre>
          <p className="text-[10px] text-[#847A6C] flex items-center gap-1">
            <ShieldCheck className="h-3 w-3 text-[#2F9E7F] shrink-0" />
            <span>
              {isFa
                ? "حالت کاملاً فقط‌خواندنی: هیچ کلید خصوصی صرافی یا سفارش‌گذاری خودکار وجود ندارد."
                : "Strictly Read-Only: zero trading API keys, zero automated order execution."}
            </span>
          </p>
        </div>

        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={onSendTestAlert}
            className="rounded-md border border-[#D4A44A]/50 bg-[#D4A44A]/15 px-3 py-1.5 text-xs font-medium text-[#E2B862] hover:bg-[#D4A44A]/25"
          >
            {isFa ? "ارسال هشدار آزمایشی" : "Send Test Desktop Alert"}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#D4A44A] px-4 py-1.5 text-xs font-semibold text-[#121110] hover:bg-[#E2B862]"
          >
            {isFa ? "ذخیره و بستن" : "Done"}
          </button>
        </div>
      </div>
    </div>
  );
};
