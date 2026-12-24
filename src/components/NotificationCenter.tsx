import React from "react";
import { Bell, BellOff, Volume2, VolumeX, Sliders, AlertTriangle, TrendingUp, Send } from "lucide-react";
import { playCustomAlertTone, type AudioAlertConfig } from "../lib/audioAlerts";
import type { NotificationSettings } from "../quant/types";

export interface RadarNotificationItem {
  id: string;
  timestampUtc: string;
  kind: "BEARISH_WARNING" | "BULLISH_WATCH" | "MACRO_ALERT";
  title: string;
  body: string;
}

interface NotificationCenterProps {
  notificationsEnabled: boolean;
  soundEnabled: boolean;
  permissionState: string;
  items: RadarNotificationItem[];
  settings: NotificationSettings;
  onUpdateSettings: (next: NotificationSettings) => void;
  onToggleNotifications: () => void;
  onToggleSound: () => void;
  onOpenAudioCustomizer?: () => void;
  onTestAlert: () => void;
  lang: "en" | "fa";
}

export function playAlertTone(
  kind: RadarNotificationItem["kind"],
  audioConfig?: AudioAlertConfig
) {
  playCustomAlertTone(kind, audioConfig);
}

export const NotificationCenter: React.FC<NotificationCenterProps> = ({
  notificationsEnabled,
  soundEnabled,
  permissionState,
  items,
  settings,
  onUpdateSettings,
  onToggleNotifications,
  onToggleSound,
  onOpenAudioCustomizer,
  onTestAlert,
  lang,
}) => {
  const isFa = lang === "fa";

  return (
    <section
      className="rounded-xl border border-rm-border bg-rm-surface p-4 space-y-3"
      data-testid="notification-center"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-rm-border">
        <div className="flex items-center gap-2">
          <Bell className="h-4 w-4 text-rm-accent" />
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa ? "مرکز نوتیفیکیشن هوشمند و هشدار ریزش طلا" : "Smart Alert & Bearish Notification Center"}
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleNotifications}
            data-testid="toggle-notifications-btn"
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              notificationsEnabled
                ? "border-rm-jade/50 bg-rm-jade/15 text-rm-jade-ink"
                : "border-rm-border bg-rm-header text-rm-subtle hover:text-rm-ink"
            }`}
          >
            {notificationsEnabled ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
            {notificationsEnabled
              ? isFa
                ? "نوتیفیکیشن فعال"
                : "Alerts On"
              : isFa
                ? "نوتیفیکیشن خاموش"
                : "Alerts Off"}
          </button>

          <button
            type="button"
            onClick={onToggleSound}
            data-testid="toggle-sound-btn"
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              soundEnabled
                ? "border-rm-accent/50 bg-rm-accent/15 text-rm-accent-hover"
                : "border-rm-border bg-rm-header text-rm-subtle hover:text-rm-ink"
            }`}
          >
            {soundEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            {isFa ? "صدای هشدار" : "Sound"}
          </button>

          {onOpenAudioCustomizer && (
            <button
              type="button"
              onClick={onOpenAudioCustomizer}
              data-testid="open-audio-customizer-btn"
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-2.5 py-1 text-xs text-rm-ink hover:border-rm-accent/60 hover:text-rm-accent-hover transition-colors"
            >
              <Sliders className="h-3 w-3" />
              {isFa ? "تنظیم صدا" : "Tones"}
            </button>
          )}

          <button
            type="button"
            onClick={onTestAlert}
            data-testid="test-notification-btn"
            className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-2.5 py-1 text-xs text-rm-ink hover:border-rm-accent/60 hover:text-rm-accent-hover transition-colors"
          >
            <Send className="h-3 w-3" />
            {isFa ? "تست هشدار" : "Test Alert"}
          </button>
        </div>
      </div>

      {/* Smart Anti-Spam Notification Controls */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-md border border-rm-border bg-rm-header p-2.5 text-[11px]">
        <label className="flex items-center justify-between gap-2 text-rm-muted">
          <span>{isFa ? "حداقل سطح هشدار:" : "Minimum Tier:"}</span>
          <select
            value={settings.minTier}
            onChange={(e) =>
              onUpdateSettings({
                ...settings,
                minTier: e.target.value as NotificationSettings["minTier"],
              })
            }
            data-testid="notif-min-tier-select"
            className="rounded border border-rm-border bg-rm-surface px-1.5 py-0.5 font-mono text-[11px] text-rm-ink"
          >
            <option value="TIER_1_AND_2">TIER 1 + TIER 2</option>
            <option value="TIER_1_ONLY">TIER 1 ONLY</option>
          </select>
        </label>

        <label className="flex items-center justify-between gap-2 text-rm-muted">
          <span>{isFa ? "فیلتر سشن:" : "Session Filter:"}</span>
          <select
            value={settings.sessionFilter}
            onChange={(e) =>
              onUpdateSettings({
                ...settings,
                sessionFilter: e.target.value as NotificationSettings["sessionFilter"],
              })
            }
            data-testid="notif-session-select"
            className="rounded border border-rm-border bg-rm-surface px-1.5 py-0.5 font-mono text-[11px] text-rm-ink"
          >
            <option value="LONDON_NY_ONLY">{isFa ? "فقط لندن / نیویورک" : "London / NY Only"}</option>
            <option value="ALL_HOURS">{isFa ? "۲۴ ساعته (همه ساعات)" : "24/7 All Hours"}</option>
          </select>
        </label>

        <label className="flex items-center gap-2 text-rm-muted cursor-pointer">
          <input
            type="checkbox"
            checked={settings.bearishReversalOverride}
            onChange={(e) =>
              onUpdateSettings({
                ...settings,
                bearishReversalOverride: e.target.checked,
              })
            }
            data-testid="notif-bearish-override"
            className="accent-rm-crimson"
          />
          <span>
            {isFa
              ? "ارسال فوری هشدار ریزش (Bearish Override)"
              : "Bearish Reversal Warning Override"}
          </span>
        </label>

        <div dir="ltr" className="text-rm-subtle font-mono tabular-nums flex items-center justify-end">
          Cooldown: {settings.cooldownMinutes}m / zone · {permissionState === "denied" ? "In-App + Sound" : `Browser: ${permissionState}`}
        </div>
      </div>

      <div className="space-y-2 max-h-44 overflow-y-auto">
        {items.length === 0 ? (
          <div className="rounded-md border border-rm-border bg-rm-header px-3 py-2 text-xs text-rm-subtle">
            {isFa
              ? "هنوز هشداری با فیلتر فعلی ثبت نشده است. با «تست هشدار» می‌توانید صدا و نوتیفیکیشن را آزمایش کنید."
              : "No notifications dispatched yet under active tier/cooldown filters."}
          </div>
        ) : (
          items.slice(0, 6).map((n) => {
            const isBear = n.kind === "BEARISH_WARNING";
            return (
              <div
                key={n.id}
                className={`rounded-md border px-3 py-2 text-xs ${
                  isBear
                    ? "border-rm-crimson/45 bg-rm-crimson/12 text-rm-crimson-ink"
                    : "border-rm-jade/35 bg-rm-jade/10 text-rm-jade-ink"
                }`}
              >
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    {isBear ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-rm-crimson" />
                    ) : (
                      <TrendingUp className="h-3.5 w-3.5 text-rm-jade" />
                    )}
                    {n.title}
                  </span>
                  <span dir="ltr" className="font-mono tabular-nums text-[10px] opacity-75">
                    {n.timestampUtc.slice(11, 19)} UTC
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] opacity-90">{n.body}</p>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
};
